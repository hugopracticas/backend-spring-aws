import { spawn } from "child_process";
import { readFile, appendFile } from "fs/promises";
import { existsSync } from 'fs';
import { parseAllDocuments } from 'yaml';
import {
  TARGET_PG_EXTRA_DEVICE_DIRECTORY,
  USER, TARGET_VOLUME_BACKUP_IP,
  SOURCE_MDBS_BACKUP_ONE, SOURCE_MDBS_BACKUP_TWO,
  TARGET_VOLUME_BACKUP_DIRECTORY_7,
  TARGET_VOLUME_BACKUP_DIRECTORY_8,
  TARGET_PG_EXTRA_DEVICE,
  TARGET_PG_EXTRA_DEVICE_IP
} from "./constants.js";
import * as fs from 'fs';
import * as path from 'path';

// We define the interface if you are handling DB objects in the script.
interface DatabaseItem {
  fullName: string; // ej: "den-dev-db-monkeylearnmain"
  shortName: string; // ej: "monkeylearnmain"
};

type CommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

function generateNotificationMessages(databases: DatabaseItem[]): void {
  // Extractors for formatting text blocks
  const fullNamesList = databases.map(db => db.fullName).join('\n');
  const shortNamesList = databases.map(db => db.shortName).join('\n');

  const pauseAlertsList = databases
    .map(db => `!pausealerts ${db.shortName} express 1h`)
    .join('\n');

  const resumeAlertsList = databases
    .map(db => `!resumealerts ${db.shortName}`)
    .join('\n');

  // Constructing the content of the messages.txt file
  const fileContent = `Hi Team, We are starting Backup migration on:

${fullNamesList}


---------------------------------------

Team, we would like to inform you that the backup migration activity for next DBs:

${shortNamesList}

will begin shortly, as approval from the integrations team is now in place.

---------------------------------------

${pauseAlertsList}


${resumeAlertsList}
  `;

  // Output path (you can save it in the project root)
  const outputPath = path.join(process.cwd(), 'messagesss.txt');

  // We store the file physically.
  fs.writeFileSync(outputPath, fileContent, 'utf-8');
  console.log(`\n📄 Archivo 'messages.txt' generado exitosamente en: ${outputPath}`);
}

function fileExists(filePath: string): boolean {
  return existsSync(filePath);
}

async function appendLineToFile(filePath: string, line: string): Promise<void> {
  await appendFile(filePath, `${line}\n`, "utf-8");
}

function findStatefulSet(docs: any[]): any | undefined {
  return docs.find((doc) => {
    return doc?.kind?.toLowerCase() === "statefulset";
  });
}

async function readLinesFromFile(filePath: string): Promise<string[]> {
  const content = await readFile(filePath, "utf8");

  return content
    .split(/\r?\n/)
    .map((line: any) => line.trim())
    .filter((line: any) => line.length > 0)
    .filter((line: any) => !line.startsWith("#"));
}

async function readFileAsString(filePath: string): Promise<string[]> {
  return await readFile(filePath, "utf8");
}

async function getSource(dc: string, type: string, podName: string){
  let yamlContent = await readFileAsString(`../pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml`);

  let tmpJSON = parseAllDocuments(yamlContent).map((doc: any) => doc.toJSON());
  //Look for the `kind: StatefulSet` and the `path` within the volumes.
  let path = findStatefulSet(tmpJSON).spec.template.spec.volumes.find((doc: any) => {
    if ( doc?.nfs?.path?.toLowerCase()?.includes(SOURCE_MDBS_BACKUP_ONE) ) {
      return doc;
    } else if ( doc?.nfs?.path?.toLowerCase()?.includes(SOURCE_MDBS_BACKUP_TWO) ) {
      return doc;
    }
  });

  //undefined
  if ( path.nfs?.path?.includes("backup1") ){
    return "backup1";
  } else {
    return "backup2";
  }

}

async function getDataBaseName(dc: string, type: string, podName: string){
  let yamlContent = await readFileAsString(`../pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml`);
  let tmpJSON = parseAllDocuments(yamlContent).map((doc: any) => doc.toJSON());
  let path = findStatefulSet(tmpJSON).spec.template.spec.volumes.find((doc: any) => {
    if ( doc?.nfs?.path?.toLowerCase()?.includes(SOURCE_MDBS_BACKUP_ONE) || doc?.nfs?.path?.toLowerCase()?.includes(SOURCE_MDBS_BACKUP_TWO)) {
      return doc;
    } else if ( doc?.nfs?.path?.toLowerCase()?.includes(TARGET_VOLUME_BACKUP_DIRECTORY_7) ||
      doc?.nfs?.path?.toLowerCase()?.includes(TARGET_VOLUME_BACKUP_DIRECTORY_8)) {
      console.log(`Seems like that this DB has been migrated already`)
      return doc;
    }
  });

  let dbName = path.nfs.path.split('/')[ path.nfs.path.split('/').length - 1 ].split('-')[3];
  return dbName;
}

function runLocalBash(
  bashScript: string
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["-s"], {
      stdio: ["pipe", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (data: any) => {
      stdout += data.toString();
    });

    child.stderr.on("data", (data: any) => {
      stderr += data.toString();
    });

    child.on("error", (error: any) => {
      reject(error);
    });

    child.on("close", (code: any) => {
      resolve({
        exitCode: code ?? 1,
        stdout,
        stderr
      });
    });

    child.stdin.write(bashScript);
    child.stdin.end();
  });
}

async function main() {

  //Clean up the `pods_to_be_migrate` file so that entries are not overwritten in the messages.
  if(fileExists("pods_to_be_migrated.txt")){
    fs.writeFileSync("pods_to_be_migrated.txt", "", "utf-8")
  }

  //Load the list of databases (DBs) that are candidates for migration
  let lines = await readLinesFromFile('list_of_DBs.txt');

  //Verify whether the YAML files exist
  for (const line of lines) {
    let parameters=line.split("-");

    let dc=parameters[0];
    let type=parameters[1];
    let podName=parameters[3];

    if ( !fileExists(`../pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml`) ||
      !fileExists(`../pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}-pg-backup.yaml`) ) {
      await appendLineToFile("no_files_found.txt",`${line}`);
    } else {
      await appendLineToFile("pods_to_be_migrated.txt",`${line}`);
    }

  }

  //Read the list of databases that will be migrated
  lines = await readLinesFromFile('pods_to_be_migrated.txt');

  //Arrangement for storing databases (new)
  const dbsToMigrate: { fullName: string; shortName: string }[] = [];

  //Obtain details regarding the DB name, such as dc, type, pod, etc.
  for (const line of lines) {
    console.log(line);
    let parameters=line.split("-");

    let dc=parameters[0];
    let type=parameters[1];
    let podName=parameters[3];

    let databaseName= await getDataBaseName(dc, type, podName);

    let cleanShortName = databaseName.replace(/_/g, '');

    //Save the database to a list
    dbsToMigrate.push({
      fullName: `${dc}-${type}-db-${podName}`,
      shortName: cleanShortName
    });

    /**Codigo comentado por migracion de extra-volume
     * Este fragmento se comenta solo para cambiar el nombre de la rama
     * de backup_migration a extra_migration
     */
    let branch=`${USER}/${dc}-${type}_${podName}_backup_migration`; //comentar una vez que termine la migracion
    //let branch=`${USER}/${dc}-${type}_${podName}_extra_migration`;
    console.log(`Preparing PR for: ${dc}-${type}-db-${podName}, in branch: ${branch}`);

    console.log(`Target pg_extra NFS: ${TARGET_PG_EXTRA_DEVICE}`)

    /**
     * Codigo comentado por migracion de extra-volume
     */
    let DESTINY;
    let source = await getSource(dc, type, podName);
    if ( source === "backup1" ) {
      DESTINY = TARGET_VOLUME_BACKUP_DIRECTORY_7;
    } else if ( source === "backup2" ) {
      DESTINY = TARGET_VOLUME_BACKUP_DIRECTORY_8;
    }

    /**
     * Codigo comentado por migracion de extra-volume
     * aqui contiene los yq del statefulset y cronjobs
     */
    const result = await runLocalBash(`
cd ../pg-scripts
git checkout master
git pull
git pull origin master
git checkout -b ${branch}

yq eval \
  '(select(.kind == "CronJob") | .spec.jobTemplate.spec.template.spec.volumes[] |
  select(.name == "${dc}-${type}-db-${podName}-pg-backup-backup").nfs.server) = "${TARGET_VOLUME_BACKUP_IP}"' \
  --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}-pg-backup.yaml

yq eval \
  '(select(.kind == "CronJob") | .spec.jobTemplate.spec.template.spec.volumes[] |
  select(.name == "${dc}-${type}-db-${podName}-pg-backup-backup").nfs.path) = "${DESTINY}/${dc}-${type}-db-${databaseName}"' \
  --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}-pg-backup.yaml

yq eval '(select(.kind == "StatefulSet") | .spec.template.spec.volumes[] |
  select(.name == "${dc}-${type}-db-${podName}-backup").nfs.server) = "${TARGET_VOLUME_BACKUP_IP}"' \
  --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml


yq eval '(select(.kind == "StatefulSet") | .spec.template.spec.volumes[] |
  select(.name == "${dc}-${type}-db-${podName}-backup").nfs.path) = "${DESTINY}/${dc}-${type}-db-${databaseName}"' \
  --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml

    `);

    console.log(result.stderr);

    /**
     * Aqui solo se dejaran los yq del extra volume
     */
//    const result = await runLocalBash(`
// cd ../pg-scripts
// git checkout master
// git pull
// git pull origin master
// git checkout -b ${branch}

// yq eval \
//   '(select(.kind == "StatefulSet") | .spec.template.spec.volumes[] |
//   select(.name == "${dc}-${type}-db-${podName}-extra").nfs.server) = "${TARGET_VOLUME_BACKUP_IP}"' \
//   --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml

// yq eval \
//   '(select(.kind == "StatefulSet") | .spec.template.spec.volumes[] |
//   select(.name == "${dc}-${type}-db-${podName}-extra").nfs.path) =
//   "${TARGET_PG_EXTRA_DEVICE_DIRECTORY}/scripts/database/configuration/postgresql_conf/template/pg_config"' \
//   --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml
//   `);

//    console.log(result.stderr);


    /**
     * Codigo comentado por migracion de extra-volume
     * Quitamos las referencias a destiny
     */
    const gitDiff = await runLocalBash(`
cd ../pg-scripts
git diff
    `);

    console.log(gitDiff.stdout);
    console.log(gitDiff.stderr);

    console.log("Commiting and Creating PR: ");
    const creatingPR = await runLocalBash(`
cd ../pg-scripts

git add .

git commit -m "feat: Volume backup migration for database: ${podName}, to: ${TARGET_VOLUME_BACKUP_IP}:${DESTINY} device"
git push origin ${branch}

gh pr create \
  --base master \
  --head ${branch} \
  --title "Volume backup migration for database: ${podName}, to: ${TARGET_VOLUME_BACKUP_IP}:${DESTINY} device" \
  --body "Volume backup migration for database: ${podName}, to: ${TARGET_VOLUME_BACKUP_IP}:${DESTINY} device"

git checkout master
git branch -d ${branch} --force
    `);

    /**
     * Codigo solo para la migracion de extra volume
     */
//    const gitDiff = await runLocalBash(`
// cd ../pg-scripts
// git diff
//   `);

//    console.log(gitDiff.stdout);
//    console.log(gitDiff.stderr);

//    console.log("Commiting and Creating PR: ");
//    const creatingPR = await runLocalBash(`
// set -e
// cd ../pg-scripts

// git add .

// git commit -m "feat: Extra volume migration for database: ${podName}, to: ${TARGET_PG_EXTRA_DEVICE} device"
// git push origin ${branch}

// gh pr create \
//   --base master \
//   --head ${branch} \
//   --title "Extra volume migration for database: ${podName} " \
//   --body "Migration of pg_extra NFS volume for database: ${podName}, to: ${TARGET_PG_EXTRA_DEVICE}"

// git checkout master
// git branch -d ${branch} --force
//   `);


    console.log(creatingPR.stdout);
    console.log(creatingPR.stderr);

    if(creatingPR.exitCode !== 0){
      throw new Error(
        `Error al crear el PR para${podName}.
        ExitCode: ${creatingPR.exitCode}
        ${creatingPR.stderr}`
      );
    }

  }

  if(dbsToMigrate.length > 0){
    generateNotificationMessages(dbsToMigrate)
  }

}

main().catch((error) => {
  console.error("Error inesperado:");
  console.error(error);
  process.exit(1);
});

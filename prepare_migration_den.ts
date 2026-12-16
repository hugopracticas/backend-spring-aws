import {fileExists} from "./utils.js";
import {
  appendLineToFile,
  readLinesFromFile,
  runLocalBash,
  getdatabaseNameInYAML
} from './utils.js'
import {
  TARGET_BACKUP_DEVICE_DIRECTORY,
  TARGET_PG_EXTRA_DEVICE_DIRECTORY,
  TARGET_BACKUP_DEVICE_IP,
  TARGET_PG_EXTRA_DEVICE_IP,
  USER
} from './constants.js'
import * as fs from 'fs';
import * as path from 'path';

// We define the interface if you are handling DB objects in the script.
interface DatabaseItem {
  fullName: string; // ej: "den-dev-db-monkeylearnmain"
  shortName: string; // ej: "monkeylearnmain"
}


//Generate Messages
function generateNotificationMessages(databases: DatabaseItem[]): void {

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

  //Output path (you can save it in the project root)
  const outputPath = path.join(process.cwd(), 'messages.txt');

  //We store the file physically.
  fs.writeFileSync(outputPath, fileContent, 'utf-8');
  console.log(`\n📄 File 'messages.txt' successfully generated in: ${outputPath}`);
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

  //Arrangement for storing databases
  const dbsToMigrate: { fullName: string; shortName: string }[] = [];

  //Obtain details regarding the DB name, such as dc, type, pod, etc.
  for (const line of lines) {
    console.log(line);
    let parameters=line.split("-");

    let dc=parameters[0];
    let type=parameters[1];
    let podName=parameters[3];

    let databaseName= await getdatabaseNameInYAML(dc, type, podName);

    let cleanShortName = databaseName.replace(/_/g, '');

    //Save the database to a list (new)
    dbsToMigrate.push({
      fullName: `${dc}-${type}-db-${podName}`,
      shortName: cleanShortName
    });

    let branch=`${USER}/${type}_${podName}_backup_migration`;
    console.log(`Preparing PR for: ${dc}-${type}-db-${podName}, in branch: ${branch}`);

    const result = await runLocalBash(`
cd ../pg-scripts
git checkout master
git pull
git pull origin master
git checkout -b ${branch}

yq eval \
  '(select(.kind == "CronJob") | .spec.jobTemplate.spec.template.spec.volumes[] |
  select(.name == "${dc}-${type}-db-${podName}-pg-backup-backup").nfs.server) = "${TARGET_BACKUP_DEVICE_IP}"' \
  --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}-pg-backup.yaml

yq eval \
  '(select(.kind == "CronJob") | .spec.jobTemplate.spec.template.spec.volumes[] |
  select(.name == "${dc}-${type}-db-${podName}-pg-backup-backup").nfs.path) = "${TARGET_BACKUP_DEVICE_DIRECTORY}/${dc}-${type}-db-${databaseName}"' \
  --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}-pg-backup.yaml

yq eval '(select(.kind == "StatefulSet") | .spec.template.spec.volumes[] |
  select(.name == "${dc}-${type}-db-${podName}-backup").nfs.server) = "${TARGET_BACKUP_DEVICE_IP}"' \
  --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml


yq eval '(select(.kind == "StatefulSet") | .spec.template.spec.volumes[] |
  select(.name == "${dc}-${type}-db-${podName}-backup").nfs.path) = "${TARGET_BACKUP_DEVICE_DIRECTORY}/${dc}-${type}-db-${databaseName}"' \
  --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml

yq eval \
  '(select(.kind == "StatefulSet") | .spec.template.spec.volumes[] |
  select(.name == "${dc}-${type}-db-${podName}-extra").nfs.server) = "${TARGET_PG_EXTRA_DEVICE_IP}"' \
  --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml

yq eval \
  '(select(.kind == "StatefulSet") | .spec.template.spec.volumes[] |
  select(.name == "${dc}-${type}-db-${podName}-extra").nfs.path) =
  "${TARGET_PG_EXTRA_DEVICE_DIRECTORY}/scripts/database/configuration/postgresql_conf/template/pg_config"' \
  --inplace production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml
    `);

    console.log(result.stderr);

    const gitDiff = await runLocalBash(`
cd ../pg-scripts
git diff
    `);

    console.log(gitDiff.stdout);
    console.log(gitDiff.stderr);

    let shouldItContinue = true; //await confirmWithY();

    if ( !shouldItContinue ){
      console.log("Aborting changes: ");
      const abortingChanges = await runLocalBash(`
cd ../pg-scripts
git restore .
git checkout master
git branch -d ${branch} --force
      `);

      console.log(abortingChanges.stdout);
      console.log(abortingChanges.stderr);

    } else {

      console.log("Commiting and Creating PR: ");
      const creatingPR = await runLocalBash(`
cd ../pg-scripts

git add .

git commit -m "feat: Volume backup migration for database: ${podName}, to: ${TARGET_BACKUP_DEVICE_IP}:${TARGET_BACKUP_DEVICE_DIRECTORY} device"
git push origin ${branch}

gh pr create \
  --base master \
  --head ${branch} \
  --title "Volume backup migration for database: ${podName}, to: ${TARGET_BACKUP_DEVICE_IP}:${TARGET_BACKUP_DEVICE_DIRECTORY} device" \
  --body "Volume backup migration for database: ${podName}, to: ${TARGET_BACKUP_DEVICE_IP}:${TARGET_BACKUP_DEVICE_DIRECTORY} device"

git checkout master
git branch -d ${branch} --force
      `);

      console.log(creatingPR.stdout);
      console.log(creatingPR.stderr);

    }

  }

  if(dbsToMigrate.length > 0){
    generateNotificationMessages(dbsToMigrate)
  }

}

main().catch((error) => {
  console.error("Unexpected error:");
  console.error(error);
  process.exit(1);
});

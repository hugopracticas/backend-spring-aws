import { spawn } from "child_process";
import { readFile, appendFile } from "fs/promises";
import { parseAllDocuments } from 'yaml';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process'
import {
  SOURCE_MDBS_BACKUP_ONE,
  SOURCE_MDBS_BACKUP_TWO,
  TARGET_VOLUME_BACKUP_IP,
  TARGET_VOLUME_BACKUP_DIRECTORY_8,
  JUMP_HOST, TARGET_HOST, USER
} from "./constants.js"

const GITHUB_REPOSITORY = "/home/egarciamaya/pg-scripts";


//const SOURCE_BACKUP_DEVICE_DIRECTORY = "mdbs_backup1";

const TARGET_VOLUME_BACKUP_DIRECTORY_7="/mdbs_backup7"

const TARGET_PG_EXTRA_DEVICE_IP = "10.42.37.4"; //Nueva
const TARGET_PG_EXTRA_DEVICE_DIRECTORY = "/mdbs_shared"; //Nueva



const TARGET_PG_EXTRA_DEVICE=`${TARGET_PG_EXTRA_DEVICE_IP}:${TARGET_PG_EXTRA_DEVICE_DIRECTORY}`


type CommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

async function confirmWithY(message = "Continue? [y/N]: "): Promise<boolean> {
  const rl = readline.createInterface({ input, output});

  const answer = await rl.question(message);
  rl.close();

  return answer.trim().toLowerCase() === 'y';
}

function redColor(text: string){
  return `\x1b[31m${text}\x1b[0m`;
}

function greenColor(text: string){
  return `\x1b[32m${text}\x1b[0m`;
}

function findStateFulSet(docs: any[]): any | undefined {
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

async function getPodSummary(dc: string, type: string, podName: string): Any {
  let yamlContent = await readFileAsString(`../pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml`);

  let kubernetesObjectsJSON = parseAllDocuments(yamlContent).map((doc) => doc.toJSON());

  let statefulSet = findStateFulSet(kubernetesObjectsJSON);

  let volumeMounts = statefulSet.spec.template.spec.containers[0].volumeMounts;
  volumeMounts = volumeMounts.filter((volumeMount: any) => {
    if ( volumeMount.mountPath === '/WAL_archive' || volumeMount.mountPath === '/pg_extra' ){
      return volumeMount;
    }
  }).reduce((acumulador: any, volume: any) => {
    acumulador.push({ name: volume.mountPath, value: volume.name });
    return acumulador;
  }, []);

  let volumes = statefulSet.spec.template.spec.volumes;
  volumes = volumes.filter( (volume: any) => {
    if ( volume.nfs ){
      return volume;
    }
  }).reduce( (acumulador: any, volume: any) => {
    acumulador[volume.name] = volume.nfs;
    return acumulador
  }, {});

  volumeMounts = volumeMounts.reduce( (acc: any, volumeTmp: any) => {
    acc[volumeTmp.name] = volumes[volumeTmp.value];
    return acc;
  }, []);

  let podSummary = {
    "namespace": statefulSet.metadata?.namespace,
    "name": statefulSet.metadata?.name,
    "volumeMounts": volumeMounts
  };

  return podSummary;

};

async function getSource(dc: string, type: string, podName: string){
  let yamlContent = await readFileAsString(`../pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml`);

  let tmpJSON = parseAllDocuments(yamlContent).map((doc: any) => doc.toJSON());

  let path = findStateFulSet(tmpJSON).spec.template.spec.volumes.find((doc: any) => {
    if ( doc?.nfs?.path?.toLowerCase()?.includes(SOURCE_MDBS_BACKUP_ONE) ) {
      return doc;
    } else if ( doc?.nfs?.path?.toLowerCase()?.includes(SOURCE_MDBS_BACKUP_TWO) ) {
      return doc;
    }
  });

  if( !path ){
    return "other";
  }

  if ( path.nfs?.path?.includes("backup1") ){
    return "backup1";
  } else {
    return "backup2";
  }

}

async function getdatabaseNameInYAML(dc: string, type: string, podName: string){
  /*
  Identificar el archivo YAML del Pod (BD) que vamos a migrar, a partir de sus parametros (dc, type, podName)
  */
  let yamlContent = await readFileAsString(`../pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml`);

  let tmpJSON = parseAllDocuments(yamlContent).map((doc: any) => doc.toJSON());

  let path = findStateFulSet(tmpJSON).spec.template.spec.volumes.find((doc: any) => {
    if ( doc?.nfs?.path?.toLowerCase()?.includes(SOURCE_MDBS_BACKUP_ONE) || doc?.nfs?.path?.toLowerCase()?.includes(SOURCE_MDBS_BACKUP_TWO)) {
      return doc;
    } else if ( doc?.nfs?.path?.toLowerCase()?.includes(TARGET_VOLUME_BACKUP_DIRECTORY_7) ||
      doc?.nfs?.path?.toLowerCase()?.includes(TARGET_VOLUME_BACKUP_DIRECTORY_8)) {
      console.log(`Seems like that this DB has been migrated already`)
      return doc;
    }
  });


  /*
  path = { name: fra1-prod-db-saintgobain-backup
           nfs:
             path: /mdbs_backup2/fra1-prod-db-saintgobain
             server: 10.42.125.4 }
  */

  /*
  [ mdbs_backup2, fra1-prod-db-saintgobain ] = size 2
  */
  /*
  [ fra1, prod, db, saintgobain ] = size 4
  */
  let dbName = path.nfs.path.split('/')[ path.nfs.path.split('/').length - 1 ].split('-')[3];

  /*
  saintgobain
  */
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

function runBashOverDoubleSsh(
  jumpHost: string,
  targetHost: string,
  bashScript: string
): Promise<CommandResult> {
  const maxRetries = 5;
  const retryDelayMs = 3000;

  const execute = (retryCount: number): Promise<CommandResult> => {
    return new Promise((resolve, reject) => {
      const child = spawn("ssh", [
        "-A",
        jumpHost,
        "ssh",
        targetHost,
        "bash -s"
      ], {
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
        const normalizedStderr = stderr
          .replace(/\r\n/g, "\n")
          .trim();

        const retryableError =
          /^kex_exchange_identification: read: Connection reset by peer\nConnection reset by \S+ port 2222$/;

        const shouldRetry =
          retryableError.test(normalizedStderr) &&
          retryCount < maxRetries;

        if (shouldRetry) {
          console.warn(
            `La conexiÃ³n SSH fue reiniciada por el servidor. ` +
            `Reintento ${retryCount + 1} de ${maxRetries} ` +
            `en ${retryDelayMs} ms...`
          );

          setTimeout(() => {
            execute(retryCount + 1)
              .then(resolve)
              .catch(reject);
          }, retryDelayMs);

          return;
        }

        resolve({
          exitCode: code ?? 1,
          stdout,
          stderr
        });
      });

      child.stdin.write(bashScript);
      child.stdin.end();
    });
  };

  return execute(0);
}

async function main() {

  /*
  The script begins its execution on the local (personal) machine.
  It synchronizes and downloads changes from the main branch.
  */
  const result = await runLocalBash(`
cd ${GITHUB_REPOSITORY}
git checkout master
git pull
git pull origin master
  `);

  console.log(`Getting latest changes from github.com repository (source of truth)`);
  console.log(result.stderr.trim() ? result.stderr: result.stdout.trim());

  /*
  We are beginning the iteration of the databases to be migrated.
  */
  let lines = await readLinesFromFile('pods_to_be_migrated.txt');

  for (const line of lines) {

    console.log();
    console.log();
    console.log();
    console.log();

    /*
    We obtain the parameters that make up a DB (Pod) based on its name.
    Separated by hyphens.
    */
    let parameters=line.split("-");

    let dc=parameters[0];
    let type=parameters[1];
    let podName=parameters[3];

    /*
    We obtain the tentative name for the database.
    */
    let databaseNameInYAML= await getdatabaseNameInYAML(dc, type, podName);
    let statefulset = await getPodSummary(dc, type, podName);

    //Obtain backup1 or backup2
    let DESTINY='';
    let source = await getSource(dc, type, podName);
    if ( source === "backup1" ) {
      DESTINY = TARGET_VOLUME_BACKUP_DIRECTORY_7;
    } else if ( source === "backup2" ) {
      DESTINY = TARGET_VOLUME_BACKUP_DIRECTORY_8;
    } else {
      console.log("Source volume different of backup1 or backup2");
    }

    let wal = `${statefulset.volumeMounts['/WAL_archive'].server}:${statefulset.volumeMounts['/WAL_archive'].path}`;
    let pg = `${statefulset.volumeMounts['/pg_extra'].server}:${statefulset.volumeMounts['/pg_extra'].path}`;

    console.log("Getting migration details for POD (master) ----------->");
    console.log(`namespace: ${greenColor(statefulset.namespace)}`);
    console.log(`statefulSet name: ${greenColor(statefulset.name)}`);
    console.log(`/WAL_archive: ${ wal.includes(DESTINY) ? greenColor(wal): redColor(wal) }`);
    console.log(`/pg_extra: ${ pg.includes(DESTINY) ? greenColor(pg): redColor(pg) }`);

//    if ( !databaseNameInYAML ) {
//      console.log(`Path not determined`);
//      await confirmWithY();
//    }

    //extra_migration
    let branch=`${USER}/${dc}-${type}_${podName}_backup_migration`;
    //let branch=`${USER}/${dc}-${type}_${podName}_extra_migration`;

    console.log();
    console.log(`Searching pod in cluster and validating against master ------------------->`);

    let findPodScript = `
kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig get po -n ${statefulset.namespace} ${statefulset.name}-0
    `;

    let findPodResult = await runBashOverDoubleSsh(JUMP_HOST, TARGET_HOST, findPodScript);

    if (findPodResult.stderr.trim()) {
      console.log("ERROR in remote terminal:");
      console.log(findPodResult.stderr);
    }

    let namespace;
    let realPodName;
    let replicas;
    let state;

    if (findPodResult.stdout.trim()) {
      let dataBasePod=findPodResult.stdout.trim().split('\n')[1].split(/\s+/);

      namespace=statefulset.namespace;
      realPodName=dataBasePod[0];
      replicas=dataBasePod[1];
      state=dataBasePod[2];

      console.log();
      if ( state === 'Running' ){
        console.log(`The pod ${greenColor(realPodName)} is ${greenColor(state)} with ${greenColor(replicas)} replicas in ${greenColor(namespace)} namespace`);
      } else {
        console.log(`The pod ${redColor(realPodName)} is ${redColor(state)} with ${redColor(replicas)} replicas in ${redColor(namespace)} namespace`);
      }

    }

    let getVolumesScript = `
kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig exec -n ${namespace} ${realPodName} -- df -h | grep WAL
kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig exec -n ${namespace} ${realPodName} -- df -h | grep pg_extra
    `;

    let getVolumesResult = await runBashOverDoubleSsh(JUMP_HOST, TARGET_HOST, getVolumesScript);

    let walVol;
    let pgExtraVol;

    if (getVolumesResult.stderr.trim()) {
      console.log("ERROR in remote terminal:");
      console.log(getVolumesResult.stderr);
    }

    if (getVolumesResult.stdout.trim()) {

      walVol = getVolumesResult.stdout.split('\n')[0].split(/\s+/)[0];
      pgExtraVol = getVolumesResult.stdout.split('\n')[1].split(/\s+/)[0];

      console.log();
      console.log(`WAL_archive in POD:`);
      console.log(`${greenColor(walVol)}`);
      console.log(`pg_extra in POD:`);
      console.log(`${greenColor(pgExtraVol)}`);
      console.log();

      const backupMigrated = walVol.includes(TARGET_VOLUME_BACKUP_DIRECTORY_7) || walVol.includes(TARGET_VOLUME_BACKUP_DIRECTORY_8);

      const extraVolume = pgExtraVol.includes(TARGET_PG_EXTRA_DEVICE);

      //if( walVol.includes(TARGET_VOLUME_BACKUP_DIRECTORY_7) || walVol.includes(TARGET_VOLUME_BACKUP_DIRECTORY_8) ){
      if( backupMigrated && extraVolume ){
        console.log(`${greenColor('DATABASE FULLY MIGRATED')}`);
        console.log('If you continue, the script will apply YAML files again, delete and recreate CronJob.');
        let validate = await confirmWithY();
        if( !validate ){
          continue;
        }
      } else {
        console.log(`${redColor('DATABASE NOT FULLY MIGRATED')}`);
        console.log();
        console.log(`${ walVol.includes(DESTINY)? greenColor(walVol) : redColor(walVol + ' is still pending') }`);
        //console.log(`${ greenColor(pgExtraVol)}`);
        console.log(`${ pgExtraVol.includes(TARGET_PG_EXTRA_DEVICE)? greenColor(pgExtraVol) : redColor(pgExtraVol + ' is still pending')}`);
      }

    }

    let newDirectoryName = walVol?.split('/')[ walVol?.split('/').length - 1 ];
    if( !newDirectoryName ){
      console.log(`Directory name needed not determined, aborting for security: ${newDirectoryName}`);
      continue;
    }
    let possibleNewPath = `${TARGET_VOLUME_BACKUP_IP}:${DESTINY}/${newDirectoryName}`;
    console.log(`New path could be needed: ${greenColor(possibleNewPath)}, validating`);
    console.log();
    //linea 465 cambia la rama
    let syncMasterScript = `
cd ~/pg-scripts/
git checkout master
git pull
git pull origin master
git checkout ${branch}
    `;

    let syncMasterResult = await runBashOverDoubleSsh(JUMP_HOST, TARGET_HOST, syncMasterScript);

    if (syncMasterResult.stdout.trim()) {
      console.log(syncMasterResult.stdout);
    }

    let target_backup_directory="/mnt/mdbs_backups/backup_fra1_tmp1";
    console.log(`Mounting volume: ${TARGET_VOLUME_BACKUP_IP}:${DESTINY} to allow postgres make changes`);
    console.log();

    let mountVolumesScript = `
set -euo pipefail

sudo mkdir -p ${target_backup_directory}

cd ~
sudo mount ${TARGET_VOLUME_BACKUP_IP}:${DESTINY} ${target_backup_directory}

TARGET_DIR="${target_backup_directory}/${newDirectoryName}"
OWNER="postgres"
GROUP="postgres"

if [ -d "$TARGET_DIR" ]; then
  echo "Directory already exists: $TARGET_DIR"
  echo

  echo "Owner and group:"
  stat -c 'Path: %n | Owner: %U | Group: %G | Permissions: %A' "$TARGET_DIR"
  echo

  echo "Content:"
  ls -la "$TARGET_DIR"

else
  echo "Directory does not exist: $TARGET_DIR"
  echo "Creating directory path..."
  sudo mkdir -p ${target_backup_directory}/${newDirectoryName}/5432

  echo "Assigning owner and group: $OWNER:$GROUP"
  sudo chown --recursive postgres:postgres ${target_backup_directory}/${newDirectoryName}

  echo "Directory created successfully: $TARGET_DIR"
  echo

  echo "Owner and group:"
  stat -c 'Path: %n | Owner: %U | Group: %G | Permissions: %A' "$TARGET_DIR"
  echo

  echo "Content:"
  ls -la "$TARGET_DIR"
fi

sudo umount ${TARGET_VOLUME_BACKUP_IP}:${DESTINY}
    `;

    let mountVolumesResult = await runBashOverDoubleSsh(JUMP_HOST, TARGET_HOST, mountVolumesScript);

    if (mountVolumesResult.stderr.trim()) {
      console.log(mountVolumesResult.stderr);
    }

    if (mountVolumesResult.stdout.trim()) {
      console.log(mountVolumesResult.stdout);
    }

    let kubectlDiffScript = `
cd ~/pg-scripts/
kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig diff -f ~/pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml
echo ""
kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig diff -f ~/pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}-pg-backup.yaml
    `;

    let kubectlDiffResult = await runBashOverDoubleSsh(JUMP_HOST, TARGET_HOST, kubectlDiffScript);

    if (kubectlDiffResult.stderr.trim()) {
      console.log(kubectlDiffResult.stderr);
    }

    if (kubectlDiffResult.stdout.trim()) {
      console.log(kubectlDiffResult.stdout);
    }

    const connectionDatabase='postgres';
    console.log(`DataBase name in YAML config file is: ${databaseNameInYAML}`);
    const getRealDBNameScript = String.raw`
set -euo pipefail

kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig exec -i -n ${namespace} ${realPodName} -- bash <<'POD_SCRIPT'
set -euo pipefail

CONNECTION_DB="${connectionDatabase}"

su - postgres -c "psql -d \"$CONNECTION_DB\" -t -A <<'SQL'
select datname
from pg_database
where datistemplate = false
  and datname not in ('postgres', 'template0', 'template1')
order by datname;
SQL"

POD_SCRIPT
    `;

    let getRealDBNameResult = await runBashOverDoubleSsh(JUMP_HOST, TARGET_HOST, getRealDBNameScript);

    if (getRealDBNameResult.stderr.trim()) {
      console.log(getRealDBNameResult.stderr);
    }

    let realDataBaseName;
    if (getRealDBNameResult.stdout.trim()) {
      if ( getRealDBNameResult.stdout.trim().split('\n').length > 1 ){
        console.log(`Several coincidences...`);
        console.log(`Logs DBs: ${JSON.stringify(getRealDBNameResult, null, 2)}`);
        console.log(`continuing with: ${databaseNameInYAML}`);
        let RshouldItContinue = await confirmWithY();
        if ( !RshouldItContinue ) {
          continue;
        }
        realDataBaseName = databaseNameInYAML;
      } else {
        realDataBaseName = getRealDBNameResult.stdout.trim();
        console.log(`DataBase name                : ${realDataBaseName}`);
      }
    }

    const isDBInUseScript = String.raw`
set -euo pipefail

kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig exec -i -n ${namespace} ${realPodName} -- bash <<'POD_SCRIPT'
set -euo pipefail

su - postgres -c "psql -d ${realDataBaseName} -t -A <<'SQL'
select coalesce(json_agg(row_to_json(t)), '[]'::json)
from (
  select
    pid,
    usename,
    datname,
    client_addr,
    application_name,
    state,
    wait_event_type,
    wait_event,
    backend_start,
    xact_start,
    query_start,
    state_change,
    now() - xact_start as transaction_duration,
    now() - query_start as query_duration,
    now() - state_change as state_duration,
    query
  from pg_stat_activity
  where pid <> pg_backend_pid()
    and datname is not null
    and (
      state = 'active'
      or state like 'idle in transaction%'
      or xact_start is not null
    )
  order by
    datname,
    xact_start nulls last,
    query_start nulls last
) t;
SQL"

POD_SCRIPT
    `;

    let isDBInUseResult = await runBashOverDoubleSsh(JUMP_HOST, TARGET_HOST, isDBInUseScript);
    let jsonQueryResponse;

    if (isDBInUseResult.stderr.trim()) {
      console.log(isDBInUseResult.stderr);
    }

    if (isDBInUseResult.stdout.trim()) {
      console.log();
      console.log(`Query result: ${isDBInUseResult.stdout}`);
      jsonQueryResponse = JSON.parse( isDBInUseResult.stdout );
      console.log( jsonQueryResponse.length === 0 ? "DataBase CAN be rebooted, NOT in used": "BD CANNOT be rebooted, BD IS STILL in used");
    }

    let shouldItContinue = await confirmWithY();

    //if ( !shouldItContinue || jsonQueryResponse.length !== 0){
    if ( !shouldItContinue ){
      console.log( redColor("ABORTING CHANGES") );
      console.log(`Pod: ${redColor(realPodName)} will NOT be rebooted, please double check DB Transactions or YAML config files`);
      continue;

    } else {

      let applyScript = `
cd ~/pg-scripts/
kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig apply -f ~/pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml
      `;

      let applyResult = await runBashOverDoubleSsh(JUMP_HOST, TARGET_HOST, applyScript);

      if (applyResult.stderr.trim()) {
        console.log(applyResult.stderr);
      }

      if (applyResult.stdout.trim()) {
        console.log(`kwad get po ${realPodName} -n ${namespace} -w`);
        console.log();
        console.log(applyResult.stdout);
      }

      //linea 682 se agrego, para cambiar a la rama
      let recreatePodAndJobScript = `
cd ~/pg-scripts/
sleep 70
kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig delete cronJob --namespace ${namespace} ${dc}-${type}-db-${podName}-pg-backup
sleep 5
kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig apply -f ~/pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}-pg-backup.yaml
git checkout master
git branch -d ${branch} --force
      `;

      let recreatePodAndJobResult = await runBashOverDoubleSsh(JUMP_HOST, TARGET_HOST, recreatePodAndJobScript);

      if (recreatePodAndJobResult.stderr.trim()) {
        console.log(recreatePodAndJobResult.stderr);
      }

      if (recreatePodAndJobResult.stdout.trim()) {
        console.log(recreatePodAndJobResult.stdout);
      }

      let pgSwitchScript = String.raw`
set -euo pipefail

kubectl --kubeconfig /sharedfs/pg-scripts/mdbs.kubeconfig exec -i -n ${namespace} ${realPodName} -- bash <<'POD_SCRIPT'
set -euo pipefail

DB_NAME="${realDataBaseName}"

VERSION_NUM=$(su - postgres -c "psql -d \"$DB_NAME\" -t -A -c 'show server_version_num;'")
VERSION_NUM=$(echo "$VERSION_NUM" | tr -d '[:space:]')

echo "Detected PostgreSQL server_version_num: $VERSION_NUM"

if [ "$VERSION_NUM" -ge 100000 ]; then
  echo "Executing pg_switch_wal()..."
  su - postgres -c "psql -d \"$DB_NAME\" -c 'select pg_switch_wal();'"
else
  echo "Executing pg_switch_xlog()..."
  su - postgres -c "psql -d \"$DB_NAME\" -c 'select pg_switch_xlog();'"
fi
POD_SCRIPT
      `;

      let pgSwitchResult = await runBashOverDoubleSsh(JUMP_HOST, TARGET_HOST, pgSwitchScript);

      if (pgSwitchResult.stderr.trim()) {
        console.log(pgSwitchResult.stderr);
      }

      if (pgSwitchResult.stdout.trim()) {
        console.log(pgSwitchResult.stdout);
      }

    }

  }

}

main().catch((error) => {
  console.error("Error inesperado:");
  console.error(error);
  process.exit(1);
});

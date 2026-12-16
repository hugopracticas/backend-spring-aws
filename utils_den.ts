import { spawn } from "child_process";
import readline from 'node:readline/promises';
import { readFile, appendFile } from "fs/promises";
import { stdin as input, stdout as output } from 'node:process'
import { parseAllDocuments } from 'yaml';
import { existsSync } from 'fs';
import { SOURCE_BACKUP_DEVICE_DIRECTORY, TARGET_BACKUP_DEVICE_DIRECTORY} from './constants.js';

type CommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export async function confirmWithY(message = "Continue? [y/N]: "): Promise<boolean> {
  const rl = readline.createInterface({ input, output});

  const answer = await rl.question(message);
  rl.close();

  return answer.trim().toLowerCase() === 'y';
}

export function fileExists(filePath: string): boolean {
  return existsSync(filePath);
}

export function redColor(text: string){
  return `\x1b[31m${text}\x1b[0m`;
}

export function greenColor(text: string){
  return `\x1b[32m${text}\x1b[0m`;
}

export function findStateFulSet(docs: any[]): any | undefined {
  return docs.find((doc) => {
    return doc?.kind?.toLowerCase() === "statefulset";
  });
}

export async function appendLineToFile(filePath: string, line: string): Promise<void> {
  await appendFile(filePath, `${line}\n`, "utf-8");
}

export async function readLinesFromFile(filePath: string): Promise<string[]> {
  const content = await readFile(filePath, "utf8");

  return content
    .split(/\r?\n/)
    .map((line: any) => line.trim())
    .filter((line: any) => line.length > 0)
    .filter((line: any) => !line.startsWith("#"));
}

export async function readFileAsString(filePath: string): Promise<string[]> {
  return await readFile(filePath, "utf8");
}

export function runLocalBash(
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

export async function getdatabaseNameInYAML(dc: string, type: string, podName: string){
  let yamlContent = await readFileAsString(`../pg-scripts/production/kubernetes/manifests/${dc}/${dc}-${type}-db-${podName}.yaml`);

  let tmpJSON = parseAllDocuments(yamlContent).map((doc: any) => doc.toJSON());

  let path = findStateFulSet(tmpJSON).spec.template.spec.volumes.find((doc: any) => {
    console.log(JSON.stringify(doc, null, 2));
    if ( doc?.nfs?.path?.toLowerCase()?.includes(SOURCE_BACKUP_DEVICE_DIRECTORY) ) {
      return doc;
    } else if ( doc?.nfs?.path?.toLowerCase()?.includes(TARGET_BACKUP_DEVICE_DIRECTORY) ) {
      console.log(`Seems like that this DB has been migrated already`)
      return doc;
    }
  });

  console.log(path);

  let dbName = path.nfs.path.split('/')[ path.nfs.path.split('/').length - 1 ].split('-')[3];
  console.log(dbName);
  return dbName;
}

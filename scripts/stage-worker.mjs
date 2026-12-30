import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targetRoot = path.join(root, 'src-tauri', 'resources', 'worker-runtime');

fs.rmSync(targetRoot, { recursive: true, force: true });
fs.mkdirSync(path.join(targetRoot, 'worker'), { recursive: true });

const workerDir = path.join(root, 'worker');
let copied = 0;
for (const entry of fs.readdirSync(workerDir)) {
  if (!entry.endsWith('.mjs')) continue;
  fs.copyFileSync(path.join(workerDir, entry), path.join(targetRoot, 'worker', entry));
  copied += 1;
}

const sourceDep = path.join(root, 'node_modules', 'patchright-core');
const targetDep = path.join(targetRoot, 'node_modules', 'patchright-core');
if (!fs.existsSync(sourceDep)) {
  throw new Error('node_modules/patchright-core가 없습니다. 먼저 npm install을 실행하세요.');
}
fs.mkdirSync(path.dirname(targetDep), { recursive: true });
fs.cpSync(sourceDep, targetDep, { recursive: true, dereference: true });

console.log(`worker runtime staged: ${copied} files + patchright-core -> ${targetRoot}`);

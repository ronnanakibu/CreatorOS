import path from 'node:path';
import { migrateJsonStoreToSqlite } from '../server/persistence/jsonToSqliteMigration';

function main() {
  const args = process.argv.slice(2);
  let dataDir = process.env.DATA_DIR || process.env.STORAGE_DIR;
  let jsonPath: string | undefined;
  let dbPath: string | undefined;
  let dryRun = false;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--data-dir' && args[i + 1]) {
      dataDir = args[++i];
    } else if (args[i] === '--json-path' && args[i + 1]) {
      jsonPath = args[++i];
    } else if (args[i] === '--db-path' && args[i + 1]) {
      dbPath = args[++i];
    } else if (args[i] === '--dry-run') {
      dryRun = true;
    } else if (args[i] === '--force') {
      force = true;
    }
  }

  const report = migrateJsonStoreToSqlite({
    dataDir,
    jsonPath,
    dbPath,
    dryRun,
    force,
  });

  console.log(JSON.stringify(report, null, 2));
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectRun) {
  try {
    main();
  } catch (err) {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

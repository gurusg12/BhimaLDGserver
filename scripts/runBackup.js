import { initMasterDatabase, getMasterDb, closeAllDatabases } from '../config/database.js';
import { createMasterBackup, createTenantBackup } from '../services/backupService.js';

async function main() {
  initMasterDatabase();
  const masterResult = await createMasterBackup();
  console.log('Master backup created:', masterResult.filename);

  const masterDb = getMasterDb();
  const firms = masterDb.prepare('SELECT id, firm_code FROM firms').all();
  for (const firm of firms) {
    try {
      const res = await createTenantBackup(firm.id);
      console.log(`Tenant backup created for ${firm.firm_code}:`, res.filename);
    } catch (err) {
      console.error(`Failed backup for ${firm.firm_code}:`, err.message);
    }
  }
  closeAllDatabases();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

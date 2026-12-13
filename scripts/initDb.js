import { initMasterDatabase, checkDatabaseIntegrity, closeAllDatabases } from '../config/database.js';

const db = initMasterDatabase();
const integrity = checkDatabaseIntegrity(db);
console.log('Master SQLite initialized:', integrity);
closeAllDatabases();

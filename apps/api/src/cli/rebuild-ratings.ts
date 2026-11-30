import { loadConfig } from '../config.js';
import { openDatabase } from '../db.js';
import { ArenaService } from '../service.js';

const config = loadConfig();
const db = openDatabase(config.databasePath);
const service = new ArenaService(db, config);

const result = service.rebuildAllRatings();
console.log(`Rebuilt ratings from ${result.processedVotes} votes.`);
db.close();

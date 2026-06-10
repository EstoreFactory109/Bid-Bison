import 'dotenv/config';
import { eventSeederService } from '../src/services/event-seeder.service.js';

console.log('Running event seeder manually...');
const count = await eventSeederService.seedAll();
console.log(`Done — ${count} new event rows created.`);
process.exit(0);

import { bootstrap } from './bootstrap.js';
import { runProcess } from './logging/fatal.js';

await runProcess('api', () => bootstrap(process.env));

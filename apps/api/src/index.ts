import { loadEnvFile } from './env';
import { startServer } from './boot';

await loadEnvFile();
await startServer();

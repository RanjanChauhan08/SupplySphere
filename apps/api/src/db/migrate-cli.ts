import { pool } from './pool.js';
import { migrate } from './migrate.js';

const client = await pool.connect();
try {
  await migrate(client, (m) => console.log(m));
  console.log('migrations up to date');
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}

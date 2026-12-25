// Loads env files once, before any other server module reads process.env.
// (.env.local wins over .env; real environment variables always win over files.)
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({
  path: [path.resolve(process.cwd(), '.env.local'), path.resolve(process.cwd(), '.env')],
  quiet: true,
});

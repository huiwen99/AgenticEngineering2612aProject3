// Lets Node resolve the extensionless relative imports in src/ (e.g. './lib/jpeg') when running tests.
import { register } from 'node:module'
register(new URL('./resolve-hook.mjs', import.meta.url))

// The GitHub Action's entry point, bundled with its dependencies into action/index.js (npm run build:action).
import { runAction } from './action.js';

process.exitCode = await runAction();

// node --import ./tests/setup.mjs --test tests/
import { registerHooks } from 'node:module';
import * as hooks from './sdk-mock/hooks.mjs';

registerHooks({ resolve: hooks.resolve });

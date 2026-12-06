import { createBaseConfig } from '@shop/config-eslint';
import { defineConfig } from 'eslint/config';

import { moduleBoundaries } from './eslint.module-boundaries.js';

export default defineConfig(createBaseConfig(import.meta.dirname), moduleBoundaries);

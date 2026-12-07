import nodeConfig from '@sqlrooms/preset-jest/node.js';

/** @type {import('ts-jest').JestConfigWithTsJest} */
export default {
  // maxWorkers is a global option: Jest ignores it inside `projects` entries.
  maxWorkers: nodeConfig.maxWorkers,
  projects: [
    {
      ...nodeConfig,
      displayName: 'node',
      testMatch: ['<rootDir>/__tests__/**/*.test.ts'],
    },
    {
      ...nodeConfig,
      displayName: 'react',
      testEnvironment: 'jest-environment-jsdom',
      testMatch: ['<rootDir>/__tests__/**/*.test.tsx'],
    },
  ],
};

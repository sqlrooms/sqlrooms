import nodeConfig from '@sqlrooms/preset-jest/node.js';

/** @type {import('ts-jest').JestConfigWithTsJest} */
export default {
  maxWorkers: nodeConfig.maxWorkers,
  projects: [
    {
      ...nodeConfig,
      displayName: 'node',
      testMatch: ['<rootDir>/__tests__/**/*.test.ts'],
      setupFiles: ['<rootDir>/jest.setup.ts'],
    },
    {
      ...nodeConfig,
      displayName: 'react',
      testEnvironment: 'jest-environment-jsdom',
      testMatch: ['<rootDir>/__tests__/**/*.test.tsx'],
      setupFiles: ['<rootDir>/jest.setup.ts'],
      setupFilesAfterEnv: ['@testing-library/jest-dom'],
    },
  ],
};

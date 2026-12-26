import ts from 'typescript-eslint';

// TypeScript handles names and types. Keep lint focused on mistakes, including the edge handler and browser tests.
export default [{
  files: ['{src,scripts,test,web/src,web/api,web/test}/**/*.{ts,tsx,js,mjs}', 'web/vite.config.ts'],
  languageOptions: { parser: ts.parser },
  plugins: { '@typescript-eslint': ts.plugin },
  rules: {
    'no-dupe-keys': 'error', 'no-duplicate-case': 'error', 'no-unreachable': 'error', 'no-unsafe-finally': 'error',
    'no-fallthrough': 'error', 'no-async-promise-executor': 'error', 'no-constant-binary-expression': 'error',
    'no-self-assign': 'error', 'no-unsafe-optional-chaining': 'error', 'no-debugger': 'error',
    '@typescript-eslint/no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
    '@typescript-eslint/no-non-null-asserted-optional-chain': 'error',
  },
}, {
  files: ['src/{client,cli,loop}.ts','web/src/{live,ui,pages,main}.{ts,tsx}'],
  rules: { '@typescript-eslint/no-explicit-any': 'error' },
}];

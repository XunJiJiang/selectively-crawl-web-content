import { defineConfig, type DummyRuleMap } from 'oxlint';

const noNodeModulesPatterns = [
  {
    group: ['node_modules', 'node_modules/**', '**/node_modules/**'],
    message: '禁止直接导入 node_modules 路径；请仅通过公开包名与官方文档接口导入第三方依赖。',
  },
];

const noElectronPaths = [
  {
    name: 'electron',
    message:
      '禁止在 projects/shared、projects/server、projects/web 及纯逻辑子模块（pure/）中直接导入 electron；请通过宿主注入窄接口解耦。',
  },
];

const noElectronPatterns = [
  {
    group: ['electron/*'],
    message:
      '禁止在 projects/shared、projects/server、projects/web 及纯逻辑子模块（pure/）中直接导入 electron 子路径。',
  },
];

const rules: DummyRuleMap = {
  'eslint/curly': ['error', 'all'],
  'import/namespace': 'error',
  'import/default': 'error',
  'import/no-named-as-default': 'warn',
  'import/no-named-as-default-member': 'warn',
  'import/no-duplicates': 'warn',
  'constructor-super': 'off',
  'for-direction': 'error',
  'getter-return': 'off',
  'no-async-promise-executor': 'error',
  'no-case-declarations': 'error',
  'no-class-assign': 'off',
  'no-compare-neg-zero': 'error',
  'no-cond-assign': 'error',
  'no-const-assign': 'off',
  'no-constant-binary-expression': 'error',
  'no-constant-condition': 'error',
  'no-control-regex': 'off',
  'no-debugger': 'error',
  'no-delete-var': 'error',
  'no-dupe-class-members': 'off',
  'no-dupe-else-if': 'error',
  'no-dupe-keys': 'off',
  'no-duplicate-case': 'error',
  'no-empty': 'error',
  'no-empty-character-class': 'error',
  'no-empty-pattern': 'error',
  'no-empty-static-block': 'error',
  'no-ex-assign': 'error',
  'no-extra-boolean-cast': 'error',
  'no-fallthrough': 'error',
  'no-func-assign': 'off',
  'no-global-assign': 'error',
  'no-import-assign': 'off',
  'no-invalid-regexp': 'error',
  'no-irregular-whitespace': 'error',
  'no-loss-of-precision': 'error',
  'no-misleading-character-class': 'error',
  'no-new-native-nonconstructor': 'off',
  'no-nonoctal-decimal-escape': 'error',
  'no-obj-calls': 'off',
  'no-prototype-builtins': 'error',
  'no-redeclare': 'off',
  'no-regex-spaces': 'error',
  'no-self-assign': 'error',
  'no-setter-return': 'off',
  'no-shadow-restricted-names': 'error',
  'no-sparse-arrays': 'error',
  'no-this-before-super': 'off',
  'no-unassigned-vars': 'error',
  'no-unexpected-multiline': 'error',
  'no-unreachable': 'off',
  'no-unsafe-finally': 'error',
  'no-unsafe-negation': 'off',
  'no-unsafe-optional-chaining': 'error',
  'no-unused-labels': 'error',
  'no-unused-private-class-members': 'error',
  'no-unused-vars': 'error',
  'no-useless-backreference': 'error',
  'no-useless-catch': 'error',
  'no-useless-escape': 'error',
  'no-with': 'off',
  'preserve-caught-error': 'error',
  'require-yield': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
  'no-var': 'error',
  'prefer-const': 'off',
  'prefer-rest-params': 'error',
  'prefer-spread': 'error',
  'no-array-constructor': 'error',
  'no-unused-expressions': 'error',
  'no-useless-constructor': 'error',
  'typescript/ban-ts-comment': [
    'error',
    {
      minimumDescriptionLength: 10,
    },
  ],
  'typescript/no-duplicate-enum-values': 'error',
  'typescript/no-dynamic-delete': 'error',
  'typescript/no-empty-object-type': 'error',
  'typescript/no-explicit-any': 'error',
  'typescript/no-extra-non-null-assertion': 'error',
  'typescript/no-extraneous-class': 'error',
  'typescript/no-invalid-void-type': 'off',
  'typescript/no-misused-new': 'error',
  'typescript/no-namespace': 'error',
  'typescript/no-non-null-asserted-nullish-coalescing': 'error',
  'typescript/no-non-null-asserted-optional-chain': 'error',
  'typescript/no-non-null-assertion': 'error',
  'typescript/no-require-imports': 'error',
  'typescript/no-this-alias': 'error',
  'typescript/no-unnecessary-type-constraint': 'error',
  'typescript/no-unsafe-declaration-merging': 'error',
  'typescript/no-unsafe-function-type': 'error',
  'typescript/no-wrapper-object-types': 'error',
  'typescript/prefer-as-const': 'error',
  'typescript/prefer-literal-enum-member': 'error',
  'typescript/prefer-namespace-keyword': 'error',
  'typescript/triple-slash-reference': 'error',
  'typescript/unified-signatures': 'error',
  'no-empty-function': 'error',
  'typescript/adjacent-overload-signatures': 'error',
  'typescript/array-type': 'error',
  'typescript/ban-tslint-comment': 'error',
  'typescript/class-literal-property-style': 'error',
  'typescript/consistent-generic-constructors': 'error',
  'typescript/consistent-indexed-object-style': 'error',
  'typescript/consistent-type-assertions': 'error',
  'typescript/consistent-type-definitions': 'allow',
  'typescript/no-confusing-non-null-assertion': 'error',
  'typescript/no-inferrable-types': 'error',
  'typescript/prefer-for-of': 'allow',
  'typescript/prefer-function-type': 'error',
  'import/extensions': [
    'error',
    'ignorePackages',
    {
      ts: 'always',
      js: 'always',
    },
  ],
  'eslint/no-restricted-imports': [
    'error',
    {
      patterns: noNodeModulesPatterns,
    },
  ],
};

export default defineConfig({
  plugins: ['unicorn'],
  options: {
    typeAware: true,
    typeCheck: true,
  },
  categories: {
    correctness: 'off',
  },
  env: {
    builtin: true,
  },
  ignorePatterns: ['projects/server/plugins/template/**', '**/*/test/**'],
  rules: {},
  overrides: [
    {
      files: ['**/*.ts', 'projects/server/plugins/**/*.ts'],
      rules,
      env: {
        es2026: true,
      },
      plugins: ['import', 'typescript'],
    },
    {
      files: [
        'projects/user-script/**/*.ts',
        'projects/browser-extension/**/*.ts',
        'projects/web/**/*.ts',
        'projects/webutils/**/*.ts',
        'projects/shared/**/*.ts',
        'projects/electron/preload/**/*.ts',
      ],
      env: {
        browser: true,
        es2026: true,
      },
    },
    {
      files: [
        'projects/server/**/*.ts',
        'projects/server/scripts/**/*.ts',
        'projects/electron/main/**/*.ts',
        'projects/electron/build/**/*.ts',
        'projects/electron/probes/**/*.ts',
        'projects/electron/vitest.config.ts',
      ],
      env: {
        node: true,
        es2026: true,
      },
    },
    {
      // Wave 0.2 probes: browser page/extension fixtures use `.js`/`.mjs` without modifying root configs.
      files: ['projects/electron/probes/**/*.{js,mjs}'],
      env: {
        browser: true,
        node: true,
        es2026: true,
      },
    },
    {
      files: [
        'projects/shared/**/*.ts',
        'projects/server/**/*.ts',
        'projects/electron/main/**/pure/**/*.ts',
      ],
      rules: {
        'eslint/no-restricted-imports': [
          'error',
          {
            paths: noElectronPaths,
            patterns: [...noNodeModulesPatterns, ...noElectronPatterns],
          },
        ],
      },
    },
    {
      files: ['projects/web/**/*.ts'],
      rules: {
        'eslint/no-restricted-imports': [
          'error',
          {
            paths: [
              ...noElectronPaths,
              {
                name: '@scwc/electron',
                message: '禁止 projects/web 直接导入 projects/electron 模块。',
              },
            ],
            patterns: [
              ...noNodeModulesPatterns,
              ...noElectronPatterns,
              {
                group: ['@scwc/electron/*', '**/projects/electron/**', '../**/electron/**'],
                message: '禁止 projects/web 直接导入 projects/electron 模块。',
              },
            ],
          },
        ],
      },
    },
    {
      files: ['projects/electron/preload/**/*.ts'],
      rules: {
        'eslint/no-restricted-imports': [
          'error',
          {
            patterns: [
              ...noNodeModulesPatterns,
              {
                group: [
                  '../main',
                  '../main/**',
                  '../../main',
                  '../../main/**',
                  '../../../main/**',
                  '**/projects/electron/main/**',
                ],
                message: '禁止 preload 导入主进程模块（../main/**）。',
              },
            ],
          },
        ],
      },
    },
  ],
});

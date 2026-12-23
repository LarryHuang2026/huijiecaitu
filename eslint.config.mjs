export default [
  { ignores: ['vendor/**', 'tests/legacy/**', 'huijie/**'] },
  {
    files: ['**/*.js'],
    languageOptions: { sourceType: 'script' },
    rules: {
      'no-dupe-args': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-unreachable': 'error',
      'no-unsafe-finally': 'error'
    }
  },
  {
    files: ['server/**/*.js'],
    languageOptions: {globals: {require:'readonly',module:'readonly',process:'readonly',Buffer:'readonly',console:'readonly',fetch:'readonly',URL:'readonly',URLSearchParams:'readonly',AbortSignal:'readonly',setInterval:'readonly',clearInterval:'readonly',setTimeout:'readonly',__dirname:'readonly'}},
    rules: {'no-undef':'error','no-unused-vars':'error'}
  },
  {
    files: ['license.js','membership-client.js','member-ui.js','membership-config.js'],
    languageOptions: {globals: {chrome:'readonly',HuiLicense:'readonly',HuiMembershipConfig:'readonly',qrcode:'readonly',crypto:'readonly',fetch:'readonly',URL:'readonly',AbortSignal:'readonly',TextDecoder:'readonly',TextEncoder:'readonly',Buffer:'readonly',atob:'readonly',module:'readonly',document:'readonly',window:'readonly',navigator:'readonly',location:'readonly',setTimeout:'readonly',clearTimeout:'readonly'}},
    rules: {'no-undef':'error','no-unused-vars':'error'}
  }
];

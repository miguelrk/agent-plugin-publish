import { defineConfig } from 'vite-plus'

export default defineConfig({
  pack: [
    {
      entry: ['src/index.ts'],
      format: ['esm'],
      dts: true,
      clean: true,
    },
    {
      entry: ['src/cli.ts'],
      format: ['esm'],
      dts: false,
      clean: false,
      deps: {
        alwaysBundle: [/.*/],
        onlyBundle: false,
      },
    },
  ],
  lint: {
    ignorePatterns: ['dist/**'],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    ignorePatterns: ['dist/**'],
    singleQuote: true,
    semi: false,
  },
})

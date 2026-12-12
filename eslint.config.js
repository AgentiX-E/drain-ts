import js from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * ESLint flat configuration.
 *
 * The package previously exposed a `lint` script that swallowed every failure
 * (`eslint src/ tests/ 2>/dev/null || echo '[lint] ESLint not configured'`)
 * while no configuration file existed at all, so the CI "lint" job could never
 * fail. This config makes the gate real: recommended JS + TypeScript rules,
 * with the project's own conventions layered on top.
 */
export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "dist-browser/**",
      "coverage/**",
      "benchmark-report/**",
      "node_modules/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
    },
    rules: {
      // Underscore-prefixed identifiers are intentional (interface conformance).
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      // `any` is used deliberately in a few benchmark/typing escape hatches.
      "@typescript-eslint/no-explicit-any": "warn",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error",
      "no-throw-literal": "error",
      "no-console": "off",
    },
  },
  {
    files: ["tests/**/*.ts", "benchmark/**/*.ts"],
    rules: {
      // Test and benchmark code may probe invalid inputs on purpose.
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
);

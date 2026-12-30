import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // ASVS 5.0.0 15.3.5: `==` converts types before it compares.
  { rules: { eqeqeq: "error" } },
  // The security policy (ADR 0014) makes the browser drop a style attribute without an error, so
  // no test would notice (ADR 0073 decision 7).
  {
    files: ["src/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='style']",
          message:
            "No style attribute: the security policy blocks it. Put the rule in src/app/globals.css and use a class or a data attribute.",
        },
      ],
    },
  },
  {
    files: ["e2e/hosted/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.property.name='clearCookies'][arguments.length=0]",
          message:
            "Use signOut() from ./support: clearing every cookie also drops the one that lets the browser into a protected preview.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;

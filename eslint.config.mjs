import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// A list that grows with use has to be read in parts.
const writtenOutList = {
  selector: "CallExpression[arguments.1.type!='ArrayExpression'] > MemberExpression.callee > Identifier.property[name='in']",
  message:
    "Pass .in() a list written out here. For ids, embed the rows in the read that found them, or use a helper in src/lib/supabase/reads.ts.",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // ASVS 5.0.0 15.3.5: `==` converts types before it compares.
  { rules: { eqeqeq: "error" } },
  { files: ["src/**/*.ts"], rules: { "no-restricted-syntax": ["error", writtenOutList] } },
  // The security policy (ADR 0014) makes the browser drop a style attribute without an error, so
  // no test would notice (ADR 0073 decision 7).
  {
    files: ["src/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        // Listed again: a later block's rule replaces an earlier one, it doesn't add to it.
        writtenOutList,
        {
          selector: "JSXAttribute[name.name='style']",
          message:
            "No style attribute: the security policy blocks it. Put the rule in src/app/globals.css and use a class or a data attribute.",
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

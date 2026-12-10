import { readdir } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repository = fileURLToPath(new URL("../", import.meta.url));
const implementation = resolve(
  repository,
  "packages/core/src/schema/elaborate.ts",
);
const files = [];
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await collect(path);
    else if (/\.[cm]?[jt]sx?$/.test(entry.name)) files.push(path);
  }
}
for (const entry of await readdir(resolve(repository, "packages"), {
  withFileTypes: true,
})) {
  if (!entry.isDirectory()) continue;
  try {
    await collect(resolve(repository, "packages", entry.name, "src"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
const config = ts.readConfigFile(
  resolve(repository, "tsconfig.base.json"),
  ts.sys.readFile,
);
if (config.error)
  throw new Error(
    ts.flattenDiagnosticMessageText(config.error.messageText, "\n"),
  );
const { options } = ts.parseJsonConfigFileContent(
  config.config,
  ts.sys,
  repository,
);
const program = ts.createProgram(files, {
  ...options,
  noEmit: true,
  jsx: ts.JsxEmit.Preserve,
});
const checker = program.getTypeChecker();
const maps = new Set(["Map", "ReadonlyMap", "WeakMap"]);
const isInterface = (type) =>
  type.getSymbol()?.getName() === "ElaboratedInterface" ||
  (type.isUnionOrIntersection() && type.types.some(isInterface));
const isMap = (type) => maps.has(type.getSymbol()?.getName());
const retiredPaintNames = new Set([
  "withPendingSceneEdits",
  "pendingEdits",
  "interimEdits",
]);
let failures = 0;
for (const path of files) {
  const source = program.getSourceFile(path);
  const report = (node, message) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    console.error(`${relative(repository, path)}:${line + 1}: ${message}`);
    failures++;
  };
  const visit = (node) => {
    if (ts.isIdentifier(node) && retiredPaintNames.has(node.text))
      report(
        node,
        "paint the accepted scene and gesture; do not restore edit predictions",
      );
    if (
      path !== implementation &&
      (ts.isNewExpression(node) || ts.isTypeReferenceNode(node))
    ) {
      const type = checker.getTypeAtLocation(node);
      if (isMap(type) && isInterface(checker.getTypeArguments(type)[1]))
        report(
          node,
          "call elaborateInterface; retain its results only inside elaborate.ts",
        );
    }
    if (
      path !== implementation &&
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "set" &&
      node.arguments.length > 1 &&
      isMap(checker.getTypeAtLocation(node.expression.expression)) &&
      isInterface(checker.getTypeAtLocation(node.arguments[1]))
    )
      report(
        node,
        "call elaborateInterface; retain its results only inside elaborate.ts",
      );
    ts.forEachChild(node, visit);
  };
  visit(source);
}
const source = program.getSourceFile(implementation);
for (const symbol of checker.getExportsOfModule(
  checker.getSymbolAtLocation(source),
)) {
  const target =
    symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  if (target.getName() === "elaborateUnremembered") {
    console.error(
      "elaborateUnremembered must remain private; call elaborateInterface",
    );
    failures++;
  }
}
if (failures) process.exitCode = 1;
else
  console.log(
    "Node interface results are remembered only inside elaborateInterface",
  );

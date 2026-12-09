import { readdir, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repository = fileURLToPath(new URL("../", import.meta.url));
let failures = 0;

async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await check(path);
    else if (/\.[jt]sx?$/.test(entry.name)) {
      const source = ts.createSourceFile(
        path,
        await readFile(path, "utf8"),
        ts.ScriptTarget.Latest,
        true,
      );
      const visit = (node) => {
        const property = ts.isPropertyAccessExpression(node)
          ? node.name
          : ts.isElementAccessExpression(node)
            ? node.argumentExpression
            : ts.isBindingElement(node)
              ? (node.propertyName ?? node.name)
              : undefined;
        const retired =
          (ts.isIdentifier(node) &&
            [
              "dragOffsetFor",
              "resizingNode",
              "setResizingNode",
              "onNodeResize",
            ].includes(node.text)) ||
          (ts.isIdentifier(node) &&
            entry.name === "CanvasHost.tsx" &&
            node.text === "dragged");
        const offsetRead =
          ["dragOffsets", "resizePreview"].includes(property?.text) ||
          (ts.isPropertyAccessExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === "dragOffsets" &&
            node.name.text !== "size");
        if (retired || offsetRead) {
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(),
          );
          console.error(
            `${relative(repository, path)}:${line + 1}: use the canvas's painted node through the node-id helper; app overlays must not read drag or resize offsets`,
          );
          failures++;
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
}

await check(resolve(repository, "packages/app/src"));
if (failures) process.exitCode = 1;
else console.log("Node overlays use canvas-painted positions");

import { registerCatalog } from "@dinkster/core";
import {
  WorkflowThreadServer,
  type WorkflowThreadInboundMessage,
} from "./workflow-thread-server.js";
import english from "./locales/en.json";
import chinese from "./locales/zh.json";

registerCatalog("en", english);
registerCatalog("zh", chinese);

const server = new WorkflowThreadServer((message) => self.postMessage(message));
self.onmessage = ({ data }: MessageEvent<WorkflowThreadInboundMessage>) => {
  server.handleMessage(data);
};

self.postMessage({ ready: true });

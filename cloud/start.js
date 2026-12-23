// The Worker's entry: the service compiled from src/, warmed up before its
// first request.
import "./warm-up.js";

export * from "./build/index.js";
export { default } from "./build/index.js";

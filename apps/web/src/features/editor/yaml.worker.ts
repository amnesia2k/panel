// monaco-yaml's worker, through a file of our own: Vite builds a worker
// imported straight from the package wrong ("Unexpected usage"; see
// monaco-yaml's README › Why doesn't it work with Vite?).
import "monaco-yaml/yaml.worker.js";

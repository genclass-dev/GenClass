// The first import of every bundle (build.mjs puts it there; patch_oss.py does it in the open-source apps). As installed, GenClass starts here, before the app's
// framework is evaluated, as it does when `import "@genclass/runtime/auto"` is the first line of an entry file.
import { install, sight } from "./way";

if (sight === "installed") install();

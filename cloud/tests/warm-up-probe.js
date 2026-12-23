// Test only: answers with how the warm-up went and whether it cleaned up.
import { practice } from "../warm-up.js";

const native = [fetch, Response, crypto.randomUUID].every((f) => String(f).includes("[native code]"));
export default { fetch: () => Response.json({ practice, native }) };

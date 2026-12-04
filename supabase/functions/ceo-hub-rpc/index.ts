import { createRpcGateway } from "./gateway.ts";
import { createVercelVerifier } from "./oidc.ts";

// Deployed with platform JWT verification off because the gateway verifies Vercel OIDC itself.
Deno.serve(createRpcGateway({
  verify: createVercelVerifier(),
  serviceKey: Deno.env.get("SUPABASE_SECRET_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
}));

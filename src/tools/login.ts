import { SsoAuth } from "@/auth/sso-login.js";
import { ToolError } from "@/errors.js";
import { textResult } from "@/format.js";
import type { ToolContext, ToolResult } from "@/interfaces/tools.js";
import type { ToolArgs } from "@/tool-args.js";

export async function handleLogin(args: ToolArgs, { client, signal }: ToolContext): Promise<ToolResult> {
  const { auth } = client;
  const force = args.boolean("force");
  if (auth instanceof SsoAuth) {
    if (force) await auth.signInAgain(signal);
    else auth.allowSignIn();
  } else if (force) {
    throw new ToolError(
      `This instance uses the ${auth.kind} from the instances file. Change it there, or remove it to sign in through the browser.`
    );
  }
  const user = await client.whoAmI(signal);
  return textResult([`Signed in to ${client.baseUrl} as ${user.username}.`, auth.describe()]);
}

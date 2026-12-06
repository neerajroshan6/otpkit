import type { OtpMessage, OtpProvider } from "@otpkitjs/core";

export interface ConsoleProviderOptions {
  /** Output sink; defaults to console.log. */
  write?: (line: string) => void;
}

/**
 * Prints messages instead of sending them. It logs the plaintext code, so
 * the factory refuses to run when NODE_ENV is "production".
 */
export function consoleProvider(options: ConsoleProviderOptions = {}): OtpProvider {
  if (process.env["NODE_ENV"] === "production")
    throw new Error("@otpkitjs/provider-console must not be used in production");
  const write = options.write ?? ((line: string) => console.log(line));
  return {
    name: "console",
    async send(message: OtpMessage) {
      write(`[otpkit:${message.channel}] to=${message.to} purpose=${message.purpose} body="${message.body}"`);
    },
  };
}

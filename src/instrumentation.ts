import { callsAreSimulated } from "@/lib/calls/mode";

/** Runs once when the server starts. A setting that asks for real calls stops the start. */
export function register(): void {
  callsAreSimulated();
}

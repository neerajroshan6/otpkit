import { runStoreContract } from "@otpkitjs/store-tests";
import { memoryStore } from "@otpkitjs/store-memory";

runStoreContract("memoryStore", { create: () => memoryStore() });

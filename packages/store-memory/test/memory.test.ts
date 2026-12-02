import { runStoreContract } from "@otpkit/store-tests";
import { memoryStore } from "@otpkit/store-memory";

runStoreContract("memoryStore", { create: () => memoryStore() });

import { runLogStoreContract } from "@otpkitjs/store-tests";
import { memoryLogStore } from "@otpkitjs/store-memory";

runLogStoreContract("memoryLogStore", { create: () => memoryLogStore() });

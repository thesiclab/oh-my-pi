import { AsyncLocalStorage } from "node:async_hooks";

const privateDialog = new AsyncLocalStorage<boolean>();

/** Keep nested dialogs in this UI flow on the operator's terminal. */
export function withPrivateDialog<T>(run: () => T): T {
	return privateDialog.run(true, run);
}

export function isPrivateDialog(): boolean {
	return privateDialog.getStore() === true;
}

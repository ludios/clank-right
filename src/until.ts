// Waits for a condition, in tests.

/**
 * Checks `condition` every 20 ms until it holds.
 *
 * @param condition What to wait for.
 * @param what Describes `condition`, for the error if it never holds.
 * @throws Error if `condition` doesn't hold within 3 seconds, which is less than a test may take.
 */
export async function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
	const deadline = Date.now() + 3_000;
	while (!(await condition())) {
		if (Date.now() > deadline) {
			throw new Error("timed out waiting until " + what);
		}
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

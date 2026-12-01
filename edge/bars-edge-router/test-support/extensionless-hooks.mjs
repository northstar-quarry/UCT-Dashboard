/** TESTS ONLY (see extensionless.mjs): resolve a relative import written without an extension to its `.js` file. */
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (e) {
    const relative = specifier.startsWith("./") || specifier.startsWith("../");
    const bare = !/\.[a-z]+$/i.test(specifier);
    if (e && e.code === "ERR_MODULE_NOT_FOUND" && relative && bare) return next(specifier + ".js", context);
    throw e;
  }
}

/** The budget of one deep read of a JavaScript indicator, known by identity (`ast/budget.js::checkBudget`, which says why).
 *  A file of its own: the sandbox's worker imports `scriptReads.js`, and must not carry the formula engine with it. */
export const SCRIPT_READ_BUDGET = Object.freeze({ scriptRead: true })

---
name: refactor
description: Use when refactoring, cleaning up code smells, restructuring modules, or reducing tech debt without changing external behavior.
---

# Safe Refactoring Protocol

1. **Lock behavior first:** Verify existing tests pass. If the target code lacks coverage, write minimal characterization tests for its current behavior before editing.
2. **Never mix hats:** Do not add features or fix unrelated bugs during a refactor pass.
3. **Small, green steps:** Apply one structural transform at a time (Extract Function, Inline Shallow Wrapper, Replace Conditional with Polymorphism, Split Phase) and re-run tests after each step.
4. **Target high-value smells only:** Prioritize duplicated logic, long parameter lists, feature envy (method using another module's data more than its own), and speculative generality (unused abstractions).
5. **Delete dead code:** Remove unused exports, flags, and fallback branches instead of commenting them out.

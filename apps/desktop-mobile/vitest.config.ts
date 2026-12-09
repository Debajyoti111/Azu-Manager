import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'desktop-mobile', include: ['tests/**/*.test.ts'], passWithNoTests: true },
});

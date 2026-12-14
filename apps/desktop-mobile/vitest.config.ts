import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'desktop-mobile',
    environment: 'jsdom',
    include: ['tests/**/*.test.{ts,tsx}'],
  },
});

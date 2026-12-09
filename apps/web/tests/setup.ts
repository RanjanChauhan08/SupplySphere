import '@testing-library/jest-dom/vitest';

process.env.JWT_ACCESS_SECRET = 'test-access-secret-that-is-at-least-32-characters';
process.env.API_URL = 'http://api.test';

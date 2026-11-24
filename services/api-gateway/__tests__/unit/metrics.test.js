/**
 * Metric labels must stay few (no ids, no attacker-chosen text) and
 * library events must be recognised from the finished request.
 */
const express = require('express');
const request = require('supertest');
const { routeLabel, loanEventFor, metricsMiddleware, register } = require('../../src/metrics');

describe('routeLabel', () => {
  test.each([
    ['/api/members/42', '/api/members'],
    ['/api/members/43?x=1', '/api/members'],
    ['/api/books/genre/Science', '/api/books'],
    ['/health', '/health'],
    ['/', '/'],
    ['/wp-admin/install.php', 'other'],
    ['/api/<script>', 'other']
  ])('%s -> %s', (url, label) => {
    expect(routeLabel(url)).toBe(label);
  });
});

describe('loanEventFor', () => {
  const id = '6745a1b2c3d4e5f6a7b8c9d0';
  test.each([
    ['POST', '/api/loans', 201, 'checkout'],
    ['POST', `/api/loans/${id}/return`, 200, 'return'],
    ['POST', `/api/loans/${id}/renew`, 200, 'renewal'],
    ['POST', '/api/holds', 201, 'hold_placed'],
    ['POST', '/api/loans', 409, null],
    ['GET', '/api/loans/member/4', 200, null],
    ['DELETE', '/api/holds/abc', 200, null]
  ])('%s %s %s -> %s', (method, path, status, event) => {
    expect(loanEventFor(method, path, status)).toBe(event);
  });
});

describe('metricsMiddleware', () => {
  test('counts a request with its route label and status', async () => {
    const app = express();
    app.use(metricsMiddleware);
    app.post('/api/auth/login', (req, res) => res.status(401).end());
    app.post('/api/loans', (req, res) => res.status(201).end());

    await request(app).post('/api/auth/login');
    await request(app).post('/api/loans');

    const text = await register.metrics();
    expect(text).toMatch(/http_requests_total\{method="POST",route="\/api\/auth",status="401"\} 1/);
    expect(text).toMatch(/cloudshelf_logins_total\{outcome="failure"\} 1/);
    expect(text).toMatch(/cloudshelf_loan_events_total\{event="checkout"\} 1/);
  });
});

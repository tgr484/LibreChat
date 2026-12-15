import { getServiceRoute, getServiceTarget } from './links';

const service = {
  title: 'Advance reports',
  url: 'https://reports.example/',
  linkPaths: ['/report'],
};
const services = { avance: service };

describe('MCP service links', () => {
  it('preserves the report identifier and handoff fragment in the service view', () => {
    const url = 'https://reports.example/report/0123456789?view=upload#access=one_time-token';
    const route = getServiceRoute(url, services);
    expect(route).toBe(`/services/avance#${encodeURIComponent(url)}`);
    expect(getServiceTarget(service, new URL(route ?? '', 'https://chat.example').hash)?.href).toBe(
      url,
    );
  });

  it.each([
    'https://reports.example.evil.example/report/123#access=token',
    'https://reports.example@evil.example/report/123',
    'https://evil.example@reports.example/report/123',
    'http://reports.example/report/123',
    'blob:https://reports.example/report/123',
    'https://reports.example/reporting/123',
    'https://reports.example/report/../api/jobs/123/archive',
    'https://reports.example/api/jobs/123/archive',
    '/report/123',
  ])('keeps unconfigured links out of the service view (%s)', (url) => {
    expect(getServiceRoute(url, services)).toBeUndefined();
    expect(getServiceTarget(service, `#${encodeURIComponent(url)}`)).toBeUndefined();
  });

  it('handles direct navigation and malformed fragments', () => {
    expect(getServiceTarget(service, '')?.href).toBe(service.url);
    expect(getServiceTarget(service, '#%')).toBeUndefined();
  });
});

import { FakeHelper } from '../../auth/services/test-fakes';
import { AddFirewallRuleDto } from '../dtos/firewall.dto';
import { FirewallService } from './firewall.service';

describe('FirewallService', () => {
  it('passes rules to the helper, leaving out an empty source', async () => {
    const helper = new FakeHelper()
      .on('firewall.rules', () => ({ installed: true, active: true, rules: [], sshPorts: [22] }))
      .on('firewall.ruleAdd', () => ({ rules: [] }))
      .on('firewall.ruleDelete', () => ({ rules: [] }));
    const service = new FirewallService(helper);

    await service.rules('t');
    await service.add('t', Object.assign(new AddFirewallRuleDto(), { action: 'allow', port: 8080, proto: 'tcp' }));
    await service.add('t', Object.assign(new AddFirewallRuleDto(), { action: 'allow', port: 5432, proto: 'tcp', from: '10.0.0.0/8' }));
    await service.remove('t', 3);

    expect(helper.calls.map((c) => [c.method, c.params])).toEqual([
      ['firewall.rules', {}],
      ['firewall.ruleAdd', { action: 'allow', port: 8080, proto: 'tcp' }],
      ['firewall.ruleAdd', { action: 'allow', port: 5432, proto: 'tcp', from: '10.0.0.0/8' }],
      ['firewall.ruleDelete', { number: 3 }],
    ]);
  });
});

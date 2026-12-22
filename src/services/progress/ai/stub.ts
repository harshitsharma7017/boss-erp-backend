import type { InsightsAi } from './types';

/** Fixed insights for e2e and scratch stacks, in the asked language. Never touches the network. */
export function createStubInsights(): InsightsAi {
  return {
    mode: 'stub',
    model: 'stub',
    async generate(input) {
      const a = input.attendance;
      const raw =
        input.lang === 'hi'
          ? {
              items: [
                {
                  area: 'attendance',
                  text: `पिछले 30 दिनों में आप ${a.visits30} बार आए, उससे पहले के 30 दिनों में ${a.visitsPrev30} बार।`,
                },
                {
                  area: 'diet',
                  text: `30 में से ${input.diet.proteinDays30} दिन आपका प्रोटीन लक्ष्य पूरा हुआ; दोपहर में दही या पनीर जोड़ना आसान है।`,
                },
              ],
              nextStep: 'अगले 7 में से 6 दिन अपना खाना लॉग करें।',
            }
          : {
              items: [
                {
                  area: 'attendance',
                  text: `You came in ${a.visits30} times in the last 30 days, against ${a.visitsPrev30} the 30 days before.`,
                },
                {
                  area: 'diet',
                  text: `You met your protein goal on ${input.diet.proteinDays30} of 30 days; curd or paneer at lunch is an easy add.`,
                },
              ],
              nextStep: 'Log meals on 6 of the next 7 days.',
            };
      return { raw, usage: { in: 0, out: 0 } };
    },
  };
}

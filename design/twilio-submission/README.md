# Twilio account review: mock-ups

Twilio asked (December 2026) for mock-ups and screenshots showing how Twilio is used.

- `CallingServiceAgent-Twilio-mockups.pdf`: all five screens in one file (attach this).
- `1-overview-architecture.png` … `5-owner-summary.png`: the same screens as images.
- `mockups.html`: the source. To re-render, open it in Chromium and screenshot each `section.screen` at 1600x1000.

The agent's spoken lines, the TwiML, and the summary emails are real output of the code, with fictional names and 555-01xx numbers. The owner call log on screen 5 is a planned feature and is labelled as a mock-up.

## Reply text for Twilio

> Hello, thank you for following up. Attached is a PDF with five screens, also attached as separate images:
>
> 1. **Overview:** CallingServiceAgent is an AI phone receptionist for small home-service businesses (plumbing, HVAC, electrical). Each business gets one local Twilio number. Customers call that number, and our agent answers, collects the job details, and emails the owner a summary.
> 2. **Caller experience:** a sample call, start to finish. The agent says it is automated in its first sentence.
> 3. **Twilio integration:** an inbound Programmable Voice webhook returns `<Connect><Stream>` TwiML, and the call audio runs over a bidirectional Media Stream. Every webhook and stream is checked against the Twilio signature.
> 4. **Emergencies and transfers:** if the caller describes a hazard (such as a gas smell) or asks for a person, we use the Calls API to update the live call with `<Dial>` to the business's on-call phone. The number's fallback URL dials the business directly if our server is unavailable.
> 5. **Owner view:** the summary email the business receives after each call.
>
> Our use is inbound voice only. We do not place outbound or marketing calls, and we do not send SMS.

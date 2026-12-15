// Run only after deploying to an isolated development org with synthetic data.
String jobId = ClaimDeskEscalation.ensureScheduled();
System.debug('ClaimDesk daily escalation job: ' + jobId);

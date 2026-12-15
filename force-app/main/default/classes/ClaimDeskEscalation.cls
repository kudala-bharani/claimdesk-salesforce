/**
 * Daily maintenance across all claim owners. No Aura, REST or invocable entry point.
 * The only writes are the escalation marker and the high-priority classification.
 * Normal claim DML invokes the existing version trigger and criteria sharing rule.
 */
public without sharing class ClaimDeskEscalation implements Schedulable, Database.Batchable<SObject> {
    private static final String JOB_NAME = 'ClaimDesk daily escalation';
    private static final String DAILY_AT_SIX = '0 0 6 * * ?';
    private final Date cutoff = Date.today();

    // Preserve the original schedule, owner and time zone on subsequent installs.
    public static String ensureScheduled() {
        String label = JOB_NAME;
        List<CronTrigger> jobs = [
            SELECT Id FROM CronTrigger
            WHERE CronJobDetail.Name = :label AND State NOT IN ('DELETED', 'COMPLETE')
            LIMIT 1
        ];
        if (!jobs.isEmpty()) {
            return String.valueOf(jobs[0].Id);
        }
        return System.schedule(JOB_NAME, DAILY_AT_SIX, new ClaimDeskEscalation());
    }

    public void execute(SchedulableContext context) {
        // A scheduled instance survives between runs. Each batch needs a fresh date.
        Database.executeBatch(new ClaimDeskEscalation(), 200);
    }

    public Database.QueryLocator start(Database.BatchableContext context) {
        return Database.getQueryLocator([
            SELECT Id FROM Claim__c
            WHERE Review_Due__c < :cutoff AND Status__c != 'Resolved'
              AND (Escalated__c = false OR Priority__c != 'High')
            WITH SYSTEM_MODE
        ]);
    }

    public void execute(Database.BatchableContext context, List<Claim__c> scope) {
        Set<Id> ids = new Map<Id, Claim__c>(scope).keySet();
        List<Claim__c> changes = new List<Claim__c>();
        // A reviewer may have resolved the claim since the query locator ran.
        // Recheck after locking so even overlapping runs increment the version once.
        for (Claim__c row : [
            SELECT Id, Review_Due__c, Priority__c, Status__c, Escalated__c
            FROM Claim__c WHERE Id IN :ids WITH SYSTEM_MODE FOR UPDATE
        ]) {
            if (row.Review_Due__c == null || row.Review_Due__c >= cutoff ||
                row.Status__c == 'Resolved' || (row.Escalated__c && row.Priority__c == 'High')) {
                continue;
            }
            changes.add(new Claim__c(Id = row.Id, Priority__c = 'High', Escalated__c = true));
        }
        if (!changes.isEmpty()) {
            // Fail the scope visibly in Apex Jobs. The next sweep can retry it.
            update as system changes;
        }
    }

    public void finish(Database.BatchableContext context) {
        // No outbound notifications. Monitor the batch through Salesforce Apex Jobs.
    }
}

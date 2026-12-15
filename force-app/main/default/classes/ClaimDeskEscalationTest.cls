@IsTest
private class ClaimDeskEscalationTest {
    private static Claim__c sample(String refCode, String priority) {
        return new Claim__c(
            Reference__c = refCode, Member__c = 'Sample member', Provider__c = 'Sample provider',
            Service__c = 'Intake', Amount__c = 97.25, Priority__c = priority, Status__c = 'New'
        );
    }

    @IsTest
    static void promotesOverdueClaimsAndHonorsBoundaryDates() {
        List<Claim__c> claims = new List<Claim__c>{
            sample('LATE', 'Standard'), sample('URGENT', 'High'), sample('TODAY', 'Standard'),
            sample('FUTURE', 'Standard'), sample('NO-DATE', 'Standard'), sample('DONE', 'Standard')
        };
        insert claims;
        // Intake assigns future dates. Move these fixtures across the boundary after insert.
        Date today = Date.today();
        List<Date> dates = new List<Date>{
            today.addDays(-1), today.addDays(-2), today, today.addDays(1), null, today.addDays(-1)
        };
        List<Claim__c> dated = new List<Claim__c>();
        for (Integer i = 0; i < claims.size(); i++) {
            dated.add(new Claim__c(Id = claims[i].Id, Review_Due__c = dates[i]));
        }
        dated[5].Status__c = 'In Review';
        dated[5].Review_Note__c = 'Reviewing the example intake.';
        update dated;
        update new Claim__c(
            Id = claims[5].Id, Status__c = 'Resolved', Review_Note__c = 'Completed the intake review.'
        );

        Test.startTest();
        // Launch through the scheduler entry point. Wait for a single Batch Apex job.
        new ClaimDeskEscalation().execute(null);
        Test.stopTest();

        Map<Id, Claim__c> saved = new Map<Id, Claim__c>([
            SELECT Id, Priority__c, Status__c, Version__c, Escalated__c, Review_Due__c FROM Claim__c
        ]);
        Assert.areEqual(6, saved.size());
        for (Integer i = 0; i < claims.size(); i++) {
            Claim__c row = saved.get(claims[i].Id);
            Assert.areEqual(i < 2, row.Escalated__c, 'Unexpected escalation for index ' + i);
            Assert.areEqual(i < 2 ? 'High' : 'Standard', row.Priority__c);
            Assert.areEqual(i == 5 ? 'Resolved' : 'New', row.Status__c);
            Assert.areEqual((i < 2 || i == 5) ? 2 : 1, row.Version__c.intValue());
            Assert.areEqual(dates[i], row.Review_Due__c);
        }
        Assert.areEqual(2, [SELECT COUNT() FROM Claim_Review__c], 'No artificial review events.');
    }

    @IsTest
    static void rechecksStaleScopeAndSkipsRowsAlreadyPromoted() {
        Claim__c openClaim = sample('OPEN-ROW', 'Standard');
        Claim__c closing = sample('CLOSING', 'Standard');
        insert new List<Claim__c>{openClaim, closing};
        Date past = Date.today().addDays(-1);
        update new List<Claim__c>{
            new Claim__c(Id = openClaim.Id, Review_Due__c = past),
            new Claim__c(Id = closing.Id, Review_Due__c = past, Status__c = 'In Review',
                         Review_Note__c = 'Checking all required documents.')
        };
        List<Claim__c> stale = [SELECT Id FROM Claim__c];
        update new Claim__c(Id = closing.Id, Status__c = 'Resolved', Review_Note__c = 'Review complete.');

        ClaimDeskEscalation batch = new ClaimDeskEscalation();
        batch.execute(null, stale);
        batch.execute(null, stale);
        Claim__c promoted = [SELECT Version__c, Escalated__c FROM Claim__c WHERE Id = :openClaim.Id];
        Assert.areEqual(2, promoted.Version__c.intValue(), 'A retry must leave the version unchanged.');
        Assert.isTrue(promoted.Escalated__c);
        Claim__c closed = [SELECT Priority__c, Escalated__c FROM Claim__c WHERE Id = :closing.Id];
        Assert.areEqual('Standard', closed.Priority__c);
        Assert.isFalse(closed.Escalated__c);
    }

    @IsTest
    static void processesFullBatchAndLeavesNoPendingRows() {
        List<Claim__c> claims = new List<Claim__c>();
        for (Integer i = 0; i < 200; i++) {
            claims.add(sample('BATCH-' + i, 'Standard'));
        }
        insert claims;
        List<Claim__c> overdue = new List<Claim__c>();
        for (Claim__c row : claims) {
            overdue.add(new Claim__c(Id = row.Id, Review_Due__c = Date.today().addDays(-1)));
        }
        update overdue;
        Test.startTest();
        Database.executeBatch(new ClaimDeskEscalation(), 200);
        Test.stopTest();
        Assert.areEqual(200, [
            SELECT COUNT() FROM Claim__c
            WHERE Escalated__c = true AND Priority__c = 'High' AND Version__c = 2
        ]);
        Assert.areEqual(0, [SELECT COUNT() FROM Claim_Review__c]);
    }

    @IsTest
    static void scheduleInstallationIsIdempotent() {
        Test.startTest();
        String firstId = ClaimDeskEscalation.ensureScheduled();
        String secondId = ClaimDeskEscalation.ensureScheduled();
        Assert.areEqual(firstId, secondId);
        CronTrigger job = [SELECT CronExpression FROM CronTrigger WHERE Id = :firstId];
        Assert.areEqual('0 0 6 * * ?', job.CronExpression);
        System.abortJob(firstId);
        Test.stopTest();
    }
}

@IsTest
private class ClaimDeskControllerTest {
    private static final String REVIEW_NOTE = 'Verified the submitted information.';

    @TestSetup
    static void grantTestAccess() {
        Id runnerId = UserInfo.getUserId();
        PermissionSet reviewer = [SELECT Id FROM PermissionSet WHERE Name = 'ClaimDesk_Reviewer' LIMIT 1];
        if ([SELECT COUNT() FROM PermissionSetAssignment
             WHERE PermissionSetId = :reviewer.Id AND AssigneeId = :runnerId] == 0) {
            insert new PermissionSetAssignment(PermissionSetId = reviewer.Id, AssigneeId = runnerId);
        }
    }

    private static Claim__c sample(String refCode) {
        return new Claim__c(
            Reference__c = refCode, Member__c = 'Demo member', Provider__c = 'Example provider',
            Service__c = 'Demo visit', Amount__c = 45.50, Priority__c = 'Standard', Status__c = 'New'
        );
    }

    private static void reject(Id claimId, String nextStatus, String note, Integer version, String code) {
        try {
            ClaimDeskController.transition(claimId, nextStatus, note, version);
            Assert.fail('The review should have been rejected.');
        } catch (AuraHandledException expected) {
            Assert.isTrue(expected.getMessage().startsWith(code + ':'), expected.getMessage());
        }
    }

    @IsTest
    static void intakeFlowAssignsDueDatesAndDefaults() {
        Claim__c urgent = sample('DUE-HIGH');
        urgent.Priority__c = 'High';
        urgent.Status__c = null;
        insert new List<Claim__c>{urgent, sample('DUE-STANDARD')};

        List<Claim__c> visible = ClaimDeskController.listClaims();
        Assert.areEqual(2, visible.size());
        for (Claim__c row : visible) {
            Integer days = row.Priority__c == 'High' ? 1 : 3;
            Assert.areEqual(Date.today().addDays(days), row.Review_Due__c);
            Assert.areEqual('New', row.Status__c);
            Assert.areEqual(0, row.Version__c.intValue());
            Assert.isNull(row.Review_Note__c);
            Assert.isTrue(ClaimDeskController.getHistory(row.Id).isEmpty());
        }
    }

    @IsTest
    static void transitionsArchiveFreshNotesInVersionOrder() {
        Claim__c row = sample('STEPS');
        insert row;
        List<String> path = new List<String>{
            'In Review', 'Needs Information', 'In Review', 'Resolved', 'In Review'
        };
        Integer version = 0;
        for (String target : path) {
            Claim__c saved = ClaimDeskController.transition(
                row.Id, target, '  ' + REVIEW_NOTE + ' Step ' + version + '  ', version
            );
            version++;
            Assert.areEqual(version, saved.Version__c.intValue());
            Assert.areEqual('STEPS', saved.Reference__c);
            Assert.areEqual(target, saved.Status__c);
            Assert.isNull(saved.Review_Note__c);
        }
        List<Claim_Review__c> history = ClaimDeskController.getHistory(row.Id);
        Assert.areEqual(5, history.size());
        Assert.areEqual('Resolved', history[0].From_Status__c);
        Assert.areEqual('In Review', history[0].To_Status__c);
        Assert.areEqual(REVIEW_NOTE + ' Step 4', history[0].Note__c);
        Assert.areEqual('New', history[4].From_Status__c);
        Assert.areEqual(1, history[4].Version__c.intValue());
        Assert.isNotNull(history[0].CreatedBy.Name);
    }

    @IsTest
    static void validatesRequestAndNoteBoundaries() {
        Claim__c row = sample('INVALID');
        insert row;
        reject(null, 'In Review', REVIEW_NOTE, 0, 'INVALID');
        reject(UserInfo.getUserId(), 'In Review', REVIEW_NOTE, 0, 'INVALID');
        reject(row.Id, 'In Review', REVIEW_NOTE, null, 'INVALID');
        reject(row.Id, 'In Review', REVIEW_NOTE, -1, 'INVALID');
        reject(row.Id, 'Resolved', REVIEW_NOTE, 0, 'INVALID');
        reject(row.Id, 'New', REVIEW_NOTE, 0, 'INVALID');
        reject(row.Id, null, REVIEW_NOTE, 0, 'INVALID');
        reject(row.Id, 'In Review', null, 0, 'INVALID');
        reject(row.Id, 'In Review', '    123456789   ', 0, 'INVALID');
        reject(row.Id, 'In Review', 'x'.repeat(501), 0, 'INVALID');
        Assert.areEqual(0, [SELECT COUNT() FROM Claim_Review__c]);
        ClaimDeskController.transition(row.Id, 'In Review', 'x'.repeat(10), 0);
        ClaimDeskController.transition(row.Id, 'Resolved', 'x'.repeat(500), 1);
        Assert.areEqual(2, [SELECT COUNT() FROM Claim_Review__c]);
    }

    @IsTest
    static void concurrentChangesRequireRefresh() {
        Claim__c row = sample('CONFLICT');
        insert row;
        ClaimDeskController.transition(row.Id, 'In Review', REVIEW_NOTE, 0);
        reject(row.Id, 'Resolved', REVIEW_NOTE, 0, 'CONFLICT');

        // A reviewer must see changes to the underlying details, too.
        update new Claim__c(Id = row.Id, Amount__c = 67);
        reject(row.Id, 'Resolved', REVIEW_NOTE, 1, 'CONFLICT');
        Claim__c current = ClaimDeskController.listClaims()[0];
        Assert.areEqual('In Review', current.Status__c);
        Assert.areEqual(2, current.Version__c.intValue());
        Assert.areEqual(1, ClaimDeskController.getHistory(row.Id).size());
    }

    @IsTest
    static void enforcesRulesEvenOutsideTheController() {
        Claim__c invalid = sample('BAD');
        invalid.Status__c = 'Resolved';
        Claim__c empty = sample('EMPTY');
        empty.Member__c = ' ';
        Claim__c negative = sample('NEGATIVE');
        negative.Amount__c = -1;
        Claim__c preVersioned = sample('PRESET');
        preVersioned.Version__c = 3;
        Claim__c noteAtIntake = sample('INITIAL');
        noteAtIntake.Review_Note__c = REVIEW_NOTE;
        for (Database.SaveResult result : Database.insert(
            new List<Claim__c>{invalid, empty, negative, preVersioned, noteAtIntake}, false
        )) {
            Assert.isFalse(result.isSuccess());
        }

        Claim__c row = sample('DIRECT');
        insert row;
        Assert.isFalse(Database.update(new Claim__c(
            Id = row.Id, Status__c = 'Resolved', Review_Note__c = REVIEW_NOTE
        ), false).isSuccess());
        Assert.isFalse(Database.update(new Claim__c(Id = row.Id, Reference__c = 'CHANGED'), false).isSuccess());
        Assert.isFalse(Database.update(new Claim__c(Id = row.Id, Version__c = 7), false).isSuccess());
        Assert.isFalse(Database.update(new Claim__c(Id = row.Id, Review_Note__c = REVIEW_NOTE), false).isSuccess());
        update new Claim__c(Id = row.Id, Status__c = 'In Review', Review_Note__c = REVIEW_NOTE);
        Assert.isFalse(Database.update(new Claim__c(Id = row.Id, Status__c = 'Resolved'), false).isSuccess());
        Assert.areEqual(1, [SELECT COUNT() FROM Claim_Review__c]);
    }

    @IsTest
    static void auditRowsAreImmutableAndCannotBeForgedOrCascaded() {
        Claim__c row = sample('AUDIT');
        insert row;
        ClaimDeskController.transition(row.Id, 'In Review', REVIEW_NOTE, 0);
        Claim_Review__c review = ClaimDeskController.getHistory(row.Id)[0];
        Assert.isFalse(Database.insert(new Claim_Review__c(
            Claim__c = row.Id, From_Status__c = 'New', To_Status__c = 'Resolved',
            Version__c = 42, Note__c = REVIEW_NOTE
        ), false).isSuccess());
        Assert.isFalse(Database.update(new Claim_Review__c(
            Id = review.Id, Note__c = 'A different note'
        ), false).isSuccess());
        Assert.isFalse(Database.delete(review, false).isSuccess());
        Assert.isFalse(Database.delete(row, false).isSuccess());
        Assert.areEqual(REVIEW_NOTE, ClaimDeskController.getHistory(row.Id)[0].Note__c);
    }

    @IsTest
    static void reviewsTwoHundredClaimsInOneTransaction() {
        List<Claim__c> rows = new List<Claim__c>();
        for (Integer i = 0; i < 200; i++) {
            rows.add(sample('BULK-' + i));
        }
        insert rows;
        for (Claim__c row : rows) {
            row.Status__c = 'In Review';
            row.Review_Note__c = REVIEW_NOTE;
        }
        Test.startTest();
        update rows;
        Test.stopTest();
        Assert.areEqual(200, [SELECT COUNT() FROM Claim_Review__c WHERE Version__c = 1]);
        Assert.areEqual(200, [SELECT COUNT() FROM Claim__c WHERE Status__c = 'In Review']);
        insert sample('OVER-LIMIT');
        Assert.areEqual(200, ClaimDeskController.listClaims().size());
    }

    @IsTest
    static void partialSaveArchivesOnlyTheSuccessfulRow() {
        Claim__c good = sample('GOOD-ROW');
        Claim__c bad = sample('BAD-ROW');
        insert new List<Claim__c>{good, bad};
        Database.SaveResult[] results = Database.update(new List<Claim__c>{
            new Claim__c(Id = good.Id, Status__c = 'In Review', Review_Note__c = REVIEW_NOTE),
            new Claim__c(Id = bad.Id, Status__c = 'Resolved', Review_Note__c = REVIEW_NOTE)
        }, false);
        Assert.isTrue(results[0].isSuccess());
        Assert.isFalse(results[1].isSuccess());
        Assert.areEqual(1, [SELECT COUNT() FROM Claim_Review__c WHERE Claim__c = :good.Id]);
        Assert.areEqual(0, [SELECT COUNT() FROM Claim_Review__c WHERE Claim__c = :bad.Id]);
    }

    private static User makeUser() {
        Profile minimal = [SELECT Id FROM Profile WHERE Name = 'Minimum Access - Salesforce' LIMIT 1];
        String uniqueId = UserInfo.getOrganizationId() + '.' + Crypto.getRandomInteger();
        User reviewer = new User(
            Username = 'cd.' + uniqueId + '@example.invalid', LastName = 'Reviewer',
            Email = 'review@example.invalid', Alias = 'cdreview', ProfileId = minimal.Id,
            TimeZoneSidKey = 'America/New_York', LocaleSidKey = 'en_US',
            EmailEncodingKey = 'UTF-8', LanguageLocaleKey = 'en_US'
        );
        insert reviewer;
        return reviewer;
    }

    @IsTest
    static void userWithoutClaimPermissionsGetsSafeErrors() {
        User unassigned = makeUser();
        Claim__c hidden = sample('RESTRICTED');
        System.runAs(new User(Id = UserInfo.getUserId())) {
            insert hidden;
        }
        System.runAs(unassigned) {
            try {
                ClaimDeskController.listClaims();
                Assert.fail('The worklist requires claim access.');
            } catch (AuraHandledException denied) {
                Assert.isTrue(denied.getMessage().startsWith('FORBIDDEN:'));
            }
            try {
                ClaimDeskController.getHistory(hidden.Id);
                Assert.fail('History requires claim access.');
            } catch (AuraHandledException denied) {
                Assert.isTrue(denied.getMessage().startsWith('FORBIDDEN:'));
            }
            reject(hidden.Id, 'In Review', REVIEW_NOTE, 0, 'FORBIDDEN');
        }
        Assert.areEqual(0, [SELECT COUNT() FROM Claim_Review__c]);
    }

    @IsTest
    static void reviewerCanOnlyAccessSharedOrOwnedClaims() {
        User reviewer = makeUser();
        PermissionSet access = [SELECT Id FROM PermissionSet WHERE Name = 'ClaimDesk_Reviewer' LIMIT 1];
        insert new PermissionSetAssignment(PermissionSetId = access.Id, AssigneeId = reviewer.Id);

        Claim__c hidden = sample('PRIVATE');
        Claim__c owned = sample('OWNED');
        owned.OwnerId = reviewer.Id;
        System.runAs(new User(Id = UserInfo.getUserId())) {
            insert new List<Claim__c>{hidden, owned};
        }
        System.runAs(reviewer) {
            List<Claim__c> visible = ClaimDeskController.listClaims();
            Assert.areEqual(1, visible.size());
            Assert.areEqual(owned.Id, visible[0].Id);
            reject(hidden.Id, 'In Review', REVIEW_NOTE, 0, 'NOT_FOUND');
            try {
                ClaimDeskController.getHistory(hidden.Id);
                Assert.fail('A hidden claim must have hidden history.');
            } catch (AuraHandledException denied) {
                Assert.isTrue(denied.getMessage().startsWith('NOT_FOUND:'));
            }
            ClaimDeskController.transition(owned.Id, 'In Review', REVIEW_NOTE, 0);
            Assert.areEqual(1, ClaimDeskController.getHistory(owned.Id).size());
            Assert.isFalse(Claim_Review__c.SObjectType.getDescribe().isCreateable());
        }
    }
}

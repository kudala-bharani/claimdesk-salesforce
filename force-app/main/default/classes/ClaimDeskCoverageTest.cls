@IsTest
private class ClaimDeskCoverageTest {
    private static final String VALID = '{"status":"Active","plan":"Summit Standard",' +
        '"policyRef":"DEMO-1001","asOf":"2026-12-15"}';

    @TestSetup
    static void fixtures() {
        Id actorId = UserInfo.getUserId();
        Id reviewerId = [SELECT Id FROM PermissionSet WHERE Name = 'ClaimDesk_Reviewer' LIMIT 1].Id;
        if ([SELECT count() FROM PermissionSetAssignment
                WHERE AssigneeId = :actorId AND PermissionSetId = :reviewerId] == 0) {
            insert new PermissionSetAssignment(AssigneeId = actorId, PermissionSetId = reviewerId);
        }
        System.runAs(new User(Id = actorId)) {
            List<Claim__c> rows = new List<Claim__c>();
            for (String code : new List<String>{'CD-DEMO-1001','CD-DEMO-1012','CD-DEMO-1013','OTHER'}) {
                rows.add(new Claim__c(
                    Reference__c = code, Member__c = 'Sample member', Provider__c = 'Demo clinic',
                    Service__c = 'Demo visit', Priority__c = 'Standard', Amount__c = 45
                ));
            }
            insert rows;
        }
    }

    private class DemoResponse implements HttpCalloutMock {
        private Integer httpStatus;
        private String responseText;
        private String expectedKey;

        DemoResponse(Integer httpStatus, String responseText, String expectedKey) {
            this.httpStatus = httpStatus;
            this.responseText = responseText;
            this.expectedKey = expectedKey;
        }

        public HttpResponse respond(HttpRequest request) {
            Assert.areEqual('GET', request.getMethod());
            Assert.isTrue(request.getEndpoint().endsWith('/policies/' + expectedKey + '.json'));
            Assert.isTrue(String.isBlank(request.getBody()));
            Assert.areEqual('application/json', request.getHeader('Accept'));
            if (httpStatus == 0) {
                throw new CalloutException('Simulated timeout');
            }
            HttpResponse response = new HttpResponse();
            response.setStatusCode(httpStatus);
            response.setBody(responseText);
            return response;
        }
    }

    private static Id fixtureId(String code) {
        return [SELECT Id FROM Claim__c WHERE Reference__c = :code LIMIT 1].Id;
    }

    private static void rejected(Id claimId, String prefix) {
        try {
            ClaimDeskCoverage.verify(claimId);
            Assert.fail('Expected lookup to fail.');
        } catch (AuraHandledException err) {
            Assert.isTrue(err.getMessage().startsWith(prefix + ':'), err.getMessage());
            Assert.isFalse(err.getMessage().contains('Simulated timeout'));
        }
    }

    @IsTest
    static void returnsOnlyValidatedSnapshotsWithoutWrites() {
        Test.setMock(HttpCalloutMock.class, new DemoResponse(200, VALID, 'DEMO-1001'));
        Id claimId = fixtureId('CD-DEMO-1001');
        Integer beforeDml = Limits.getDmlStatements();
        Map<String, String> result = ClaimDeskController.verifyPolicy(claimId);
        Assert.areEqual(4, result.size());
        Assert.areEqual('Active', result.get('status'));
        Assert.areEqual('Summit Standard', result.get('plan'));
        Assert.areEqual('DEMO-1001', result.get('policyRef'));
        Assert.areEqual('2026-12-15', result.get('asOf'));
        Assert.areEqual(beforeDml, Limits.getDmlStatements());
    }

    @IsTest
    static void distinguishesExpiredAndMissingPolicies() {
        Test.setMock(HttpCalloutMock.class, new DemoResponse(200, VALID.replace('Active', 'Expired'), 'DEMO-1001'));
        Assert.areEqual('Expired', ClaimDeskCoverage.verify(fixtureId('CD-DEMO-1001')).get('status'));
        String missing = VALID.replace('Active', 'Not found').replace('Summit Standard', '').replace('1001','1012');
        Test.setMock(HttpCalloutMock.class, new DemoResponse(200, missing, 'DEMO-1012'));
        Assert.areEqual('Not found', ClaimDeskCoverage.verify(fixtureId('CD-DEMO-1012')).get('status'));
    }

    @IsTest
    static void blocksUnsupportedReferencesBeforeCallout() {
        Integer beforeCalls = Limits.getCallouts();
        rejected(null, 'INVALID');
        rejected(UserInfo.getUserId(), 'INVALID');
        rejected(fixtureId('CD-DEMO-1013'), 'INVALID');
        rejected(fixtureId('OTHER'), 'INVALID');
        Assert.areEqual(beforeCalls, Limits.getCallouts());
    }

    @IsTest
    static void rejectsMalformedSnapshotsAndTransportErrors() {
        Id claimId = fixtureId('CD-DEMO-1001');
        for (String payload : new List<String>{
            '[]', '{', '{"status":"Active"}', VALID + '{}', VALID.repeat(30),
            VALID.replace('1001', '1002'), VALID.replace('Active', 'Unknown'),
            VALID.replace('Active', 'Not found'), VALID.replace('Summit Standard', ''),
            VALID.replace('2026-12-15', '2026-13-30'), VALID.replace('"Active"', 'false'),
            VALID.replace('"Active"', '"Active","status":"Expired"')
        }) {
            Test.setMock(HttpCalloutMock.class, new DemoResponse(200, payload, 'DEMO-1001'));
            rejected(claimId, 'UNAVAILABLE');
        }
        for (Integer code : new List<Integer>{404, 503, 0}) {
            Test.setMock(HttpCalloutMock.class, new DemoResponse(code, VALID, 'DEMO-1001'));
            rejected(claimId, 'UNAVAILABLE');
        }
    }
}

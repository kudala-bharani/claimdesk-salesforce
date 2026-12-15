@IsTest
private class ClaimDeskRestTest {
    private static final String BASE = '/services/apexrest/claimdesk/v1/claims';
    private static final String ITEM = BASE + '/EXAMPLE-070';
    private static final String SAMPLE = '{"reference":"EXAMPLE-070","member":"Sample Member",' +
        '"provider":"Example Clinic","service":"Demo visit","amount":125.45,"priority":"High"}';
    private static final String OPEN = '{"nextStatus":"In Review","note":"Starting review now",' +
        '"expectedVersion":0}';

    // Exercise the same CRUD and FLS boundary as a provisioned partner.
    @TestSetup
    static void assignIntegrationAccess() {
        Id actorId = UserInfo.getUserId();
        List<PermissionSetAssignment> assignments = new List<PermissionSetAssignment>();
        Set<String> names = new Set<String>{ 'ClaimDesk_Integration', 'ClaimDesk_Reviewer' };
        Map<Id, PermissionSet> grants = new Map<Id, PermissionSet>([
            SELECT Id FROM PermissionSet WHERE Name IN :names
        ]);
        Set<Id> missing = grants.keySet().clone();
        for (PermissionSetAssignment granted : [
            SELECT PermissionSetId FROM PermissionSetAssignment
            WHERE AssigneeId = :actorId AND PermissionSetId IN :missing
        ]) {
            grants.remove(granted.PermissionSetId);
        }
        for (Id grantId : grants.keySet()) {
            assignments.add(new PermissionSetAssignment(AssigneeId = actorId, PermissionSetId = grantId));
        }
        if (!assignments.isEmpty()) {
            insert assignments;
        }
    }

    private static void prepare(String verb, String path, String body, String mediaType) {
        RestRequest req = new RestRequest();
        req.requestURI = path;
        req.httpMethod = verb;
        if (body != null) {
            req.requestBody = Blob.valueOf(body);
        }
        if (mediaType != null) {
            req.addHeader('Content-Type', mediaType);
        }
        RestContext.request = req;
        RestContext.response = new RestResponse();
    }

    private static Map<String, Object> send(String verb, String path, String body, Integer expectedCode) {
        prepare(verb, path, body, 'application/json; charset=UTF-8');
        if (verb == 'POST') {
            ClaimDeskRest.createClaim();
        } else if (verb == 'PATCH') {
            ClaimDeskRest.reviewClaim();
        } else {
            ClaimDeskRest.readClaim();
        }
        String response = RestContext.response.responseBody.toString();
        Assert.areEqual(expectedCode, RestContext.response.statusCode, response);
        Map<String, Object> result = (Map<String, Object>) JSON.deserializeUntyped(response);
        if (expectedCode < 300) {
            Assert.areEqual(new Set<String>{ 'reference', 'status', 'version', 'reviewDue' }, result.keySet());
        } else {
            Assert.areEqual(new Set<String>{ 'error' }, result.keySet());
        }
        return result;
    }

    @IsTest
    static void createReadReview() {
        Map<String, Object> created = send('POST', BASE, SAMPLE, 201);
        Assert.areEqual('EXAMPLE-070', created.get('reference'));
        Assert.areEqual('New', created.get('status'));
        Assert.areEqual(0, created.get('version'));
        Assert.areEqual(Date.today().addDays(1), Date.valueOf((String)created.get('reviewDue')));
        Assert.areEqual(created, send('GET', ITEM, null, 200));

        Map<String, Object> changed = send('PATCH', ITEM, OPEN, 200);
        Assert.areEqual('In Review', changed.get('status'));
        Assert.areEqual(1, changed.get('version'));
        Assert.areEqual(changed, send('GET', ITEM, null, 200));
        Assert.areEqual('Starting review now', [SELECT Note__c FROM Claim_Review__c LIMIT 1].Note__c);
    }

    @IsTest
    static void rejectsReplayWithoutOverwriting() {
        send('POST', BASE, SAMPLE, 201);
        Assert.areEqual('CONFLICT', send('POST', BASE, SAMPLE.replace('125.45', '800'), 409).get('error'));
        Assert.areEqual(1, [SELECT count() FROM Claim__c]);
        Assert.areEqual(125.45, [SELECT Amount__c FROM Claim__c LIMIT 1].Amount__c);
        send('PATCH', ITEM, OPEN, 200);
        Assert.areEqual('CONFLICT', send('PATCH', ITEM, OPEN, 409).get('error'));
        Assert.areEqual(1, [SELECT count() FROM Claim_Review__c]);
    }

    @IsTest
    static void enforcesReviewRulesAndVersionType() {
        send('POST', BASE, SAMPLE, 201);
        Assert.areEqual('INVALID_REVIEW', send('PATCH', ITEM, OPEN.replace('In Review', 'Resolved'), 400).get('error'));
        send('PATCH', ITEM, OPEN.replace('Starting review now', 'short'), 400);
        send('PATCH', ITEM, OPEN.replace(':0', ':"0"'), 400);
        send('PATCH', ITEM, OPEN.replace(':0', ':-1'), 400);
        Assert.areEqual('New', send('GET', ITEM, null, 200).get('status'));
        Assert.areEqual(0, [SELECT count() FROM Claim_Review__c]);
    }

    @IsTest
    static void rejectsAmbiguousOrInvalidBodies() {
        for (String sampleBody : new List<String>{
            null, '{', '[]', '{}', SAMPLE + '{}',
            SAMPLE.replace('EXAMPLE-070', 'bad/path'),
            SAMPLE.replace('125.45', '"125.45"'), SAMPLE.replace('125.45', '125.456'),
            SAMPLE.replace('125.45', '0'), SAMPLE.replace('High', 'Unknown'),
            SAMPLE.replace('"Sample Member"', 'null'),
            SAMPLE.replace('"High"', '"High","priority":"Standard"'),
            SAMPLE.replace('"High"', '"High","OwnerId":"unexpected"')
        }) {
            Assert.areEqual('INVALID_INPUT', send('POST', BASE, sampleBody, 400).get('error'));
        }
        Assert.areEqual(0, [SELECT count() FROM Claim__c]);
    }

    @IsTest
    static void rejectsOversizeUnsupportedAndMissingRecords() {
        send('POST', BASE, SAMPLE.repeat(70), 413);
        prepare('POST', BASE, SAMPLE, 'text/plain');
        ClaimDeskRest.createClaim();
        Assert.areEqual(415, RestContext.response.statusCode);
        send('GET', BASE, null, 404);
        send('POST', ITEM, SAMPLE, 404);
        send('GET', ITEM + '/extra', null, 400);
        send('GET', ITEM, null, 404);
        send('PATCH', ITEM, OPEN, 404);
    }
}

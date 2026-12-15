/** Read-only lookup for the twelve synthetic intake records. No claim data in the request body. */
public with sharing class ClaimDeskCoverage {
    private static final Set<String> FIELDS = new Set<String>{'status', 'plan', 'policyRef', 'asOf'};
    private static final Set<String> STATUSES = new Set<String>{'Active', 'Expired', 'Not found'};

    public static Map<String, String> verify(Id claimId) {
        if (claimId == null || claimId.getSObjectType() != Claim__c.SObjectType) {
            throw failure('INVALID: Select a claim.');
        }
        List<Claim__c> claims;
        try {
            claims = [
                SELECT Reference__c FROM Claim__c WHERE Id = :claimId WITH USER_MODE
            ];
        } catch (QueryException denied) {
            throw failure('FORBIDDEN: You cannot check this claim.');
        }
        if (claims.isEmpty()) {
            throw failure('NOT_FOUND: Claim unavailable.');
        }

        String refCode = claims[0].Reference__c;
        if (String.isBlank(refCode) || !Pattern.matches('CD-DEMO-10(0[1-9]|1[0-2])', refCode)) {
            throw failure('INVALID: Policy lookup is limited to the twelve seeded demo claims.');
        }
        // Derive a public fixture key only after checking the complete reference.
        String key = 'DEMO-' + refCode.right(4);
        HttpRequest request = new HttpRequest();
        request.setMethod('GET');
        request.setEndpoint('callout:ClaimDesk_Policy/policies/' + key + '.json');
        request.setHeader('Accept', 'application/json');
        request.setTimeout(5000);
        HttpResponse response;
        try {
            response = new Http().send(request);
        } catch (CalloutException ex) {
            throw unavailable();
        }

        // A 404 may mean a missing deployment. Only a validated fixture can say
        // "Not found", and this result never changes the underlying claim.
        if (response == null || response.getStatusCode() != 200 ||
                response.getBodyAsBlob() == null || response.getBodyAsBlob().size() > 2048) {
            throw unavailable();
        }
        try {
            return decode(response.getBody(), key);
        } catch (Exception invalidResponse) {
            // Do not expose HTML error pages, invalid dates or response text.
            throw unavailable();
        }
    }

    private static Map<String, String> decode(String payload, String key) {
        JSONParser parser = JSON.createParser(payload);
        if (parser.nextToken() != JSONToken.START_OBJECT) {
            throw unavailable();
        }
        Map<String, String> result = new Map<String, String>();
        while (parser.nextToken() != JSONToken.END_OBJECT) {
            if (parser.getCurrentToken() != JSONToken.FIELD_NAME) {
                throw unavailable();
            }
            String fieldName = parser.getText();
            if (!FIELDS.contains(fieldName) || result.containsKey(fieldName) ||
                    parser.nextToken() != JSONToken.VALUE_STRING) {
                throw unavailable();
            }
            result.put(fieldName, parser.getText());
        }
        if (parser.nextToken() != null || result.size() != FIELDS.size() ||
                !key.equals(result.get('policyRef')) || !STATUSES.contains(result.get('status'))) {
            throw unavailable();
        }
        String plan = result.get('plan');
        Boolean missing = result.get('status') == 'Not found';
        if (missing ? plan.length() != 0 : !Pattern.matches('[A-Za-z0-9][A-Za-z0-9 -]{0,59}', plan)) {
            throw unavailable();
        }
        String asOf = result.get('asOf');
        if (!Pattern.matches('[0-9]{4}-[0-9]{2}-[0-9]{2}', asOf) ||
                JSON.serialize(Date.valueOf(asOf)) != JSON.serialize(asOf)) {
            throw unavailable();
        }
        return result;
    }

    private static AuraHandledException unavailable() {
        return failure('UNAVAILABLE: Demo policy lookup failed. Retry or check the named credential.');
    }

    private static AuraHandledException failure(String message) {
        AuraHandledException problem = new AuraHandledException(message);
        problem.setMessage(message);
        return problem;
    }
}

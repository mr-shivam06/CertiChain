// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// Same design as lib/blockchain.js, as an Ethereum-style smart contract.
/// Only fingerprints are stored. No names, no roll numbers.
contract CertiChain {
    address public admin;                         // adds and removes universities
    mapping(address => bool) public isIssuer;     // authorized universities

    enum Status { None, Valid, Revoked }
    struct Record {
        bytes32 fingerprint;                      // SHA-256 of the certificate data
        address issuer;
        Status status;
        uint64 issuedAt;
        uint64 revokedAt;
    }
    mapping(bytes32 => Record) private records;   // key = sha256("certichain:" + certificateId)

    event IssuerAdded(address indexed issuer);
    event IssuerRemoved(address indexed issuer);
    event CertificateIssued(bytes32 indexed certRef, bytes32 fingerprint, address indexed issuer);
    event CertificateRevoked(bytes32 indexed certRef, address indexed issuer);

    modifier onlyAdmin() { require(msg.sender == admin, "Only admin"); _; }
    modifier onlyIssuer() { require(isIssuer[msg.sender], "Not an authorized university"); _; }

    constructor() { admin = msg.sender; }

    function addIssuer(address u) external onlyAdmin { isIssuer[u] = true; emit IssuerAdded(u); }
    function removeIssuer(address u) external onlyAdmin { isIssuer[u] = false; emit IssuerRemoved(u); }

    function issue(bytes32 certRef, bytes32 fingerprint) external onlyIssuer {
        require(records[certRef].status == Status.None, "Already issued");
        records[certRef] = Record(fingerprint, msg.sender, Status.Valid, uint64(block.timestamp), 0);
        emit CertificateIssued(certRef, fingerprint, msg.sender);
    }

    /// Revocation is a new event. The original issue event stays in the chain history.
    function revoke(bytes32 certRef) external onlyIssuer {
        Record storage r = records[certRef];
        require(r.status == Status.Valid, "Not an active certificate");
        require(r.issuer == msg.sender, "Only the issuing university can revoke");
        r.status = Status.Revoked;
        r.revokedAt = uint64(block.timestamp);
        emit CertificateRevoked(certRef, msg.sender);
    }

    /// Anyone can call this. Returns the fingerprint and status for a certificate reference.
    function verify(bytes32 certRef) external view returns (bytes32 fingerprint, address issuer, Status status) {
        Record storage r = records[certRef];
        return (r.fingerprint, r.issuer, r.status);
    }
}

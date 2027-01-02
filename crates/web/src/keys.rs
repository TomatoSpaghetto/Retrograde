use k256::ecdh::diffie_hellman;
use k256::schnorr::{Signature, SigningKey, VerifyingKey};
use k256::{PublicKey, SecretKey};

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok())
        .collect()
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{:02x}", x)).collect()
}

fn arr32(s: &str) -> Option<[u8; 32]> {
    unhex(s)?.try_into().ok()
}

pub fn public(sk: &str) -> String {
    arr32(sk)
        .and_then(|b| SigningKey::from_bytes(&b).ok())
        .map(|k| hex(&k.verifying_key().to_bytes()))
        .unwrap_or_default()
}

pub fn sign(sk: &str, msg: &str, aux: &str) -> String {
    let (Some(k), Some(m), Some(a)) = (arr32(sk), unhex(msg), arr32(aux)) else { return String::new() };
    let Ok(key) = SigningKey::from_bytes(&k) else { return String::new() };
    key.sign_raw(&m, &a).map(|s| hex(&s.to_bytes())).unwrap_or_default()
}

pub fn verify(pk: &str, msg: &str, sig: &str) -> bool {
    let (Some(p), Some(m), Some(s)) = (arr32(pk), unhex(msg), unhex(sig)) else { return false };
    let (Ok(key), Ok(sig)) = (VerifyingKey::from_bytes(&p), Signature::try_from(s.as_slice())) else { return false };
    key.verify_raw(&m, &sig).is_ok()
}

pub fn shared(sk: &str, pk: &str) -> String {
    let (Some(k), Some(p)) = (arr32(sk), arr32(pk)) else { return String::new() };
    let Ok(secret) = SecretKey::from_slice(&k) else { return String::new() };
    let mut sec1 = [0u8; 33];
    sec1[0] = 2;
    sec1[1..].copy_from_slice(&p);
    let Ok(point) = PublicKey::from_sec1_bytes(&sec1) else { return String::new() };
    hex(diffie_hellman(secret.to_nonzero_scalar(), point.as_affine()).raw_secret_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bip340_vectors() {
        let cases = [
            ("0000000000000000000000000000000000000000000000000000000000000003", "F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9", "0000000000000000000000000000000000000000000000000000000000000000", "0000000000000000000000000000000000000000000000000000000000000000", "E907831F80848D1069A5371B402410364BDF1C5F8307B0084C55F1CE2DCA821525F66A4A85EA8B71E482A74F382D2CE5EBEEE8FDB2172F477DF4900D310536C0"),
            ("B7E151628AED2A6ABF7158809CF4F3C762E7160F38B4DA56A784D9045190CFEF", "DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659", "0000000000000000000000000000000000000000000000000000000000000001", "243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89", "6896BD60EEAE296DB48A229FF71DFE071BDE413E6D43F917DC8DCF8C78DE33418906D11AC976ABCCB20B091292BFF4EA897EFCB639EA871CFA95F6DE339E4B0A"),
            ("C90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B14E5C9", "DD308AFEC5777E13121FA72B9CC1B7CC0139715309B086C960E18FD969774EB8", "C87AA53824B4D7AE2EB035A2B5BBBCCC080E76CDC6D1692C4B0B62D798E6D906", "7E2D58D8B3BCDF1ABADEC7829054F90DDA9805AAB56C77333024B9D0A508B75C", "5831AAEED7B44BB74E5EAB94BA9D4294C49BCF2A60728D8B4C200F50DD313C1BAB745879A5AD954A72C45A91C3A51D3C7ADEA98D82F8481E0E1E03674A6F3FB7"),
        ];
        for (sk, pk, aux, msg, sig) in cases {
            assert_eq!(public(sk), pk.to_lowercase());
            assert_eq!(sign(sk, msg, aux), sig.to_lowercase());
            assert!(verify(&pk.to_lowercase(), msg, sig));
            let mut bad = sig.to_lowercase();
            bad.replace_range(0..2, if &bad[0..2] == "00" { "01" } else { "00" });
            assert!(!verify(&pk.to_lowercase(), msg, &bad));
        }
    }

    #[test]
    fn shared_secret_matches_both_ways() {
        let a = "0000000000000000000000000000000000000000000000000000000000000003";
        let b = "B7E151628AED2A6ABF7158809CF4F3C762E7160F38B4DA56A784D9045190CFEF";
        let ab = shared(a, &public(b));
        let ba = shared(b, &public(a));
        assert_eq!(ab.len(), 64);
        assert_eq!(ab, ba);
        assert!(shared(a, "00").is_empty());
        assert!(public("zz").is_empty());
    }
}

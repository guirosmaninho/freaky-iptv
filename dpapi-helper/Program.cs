using System.Security.Cryptography;
using System.Text;

if (args.Length != 1 || args[0] != "unprotect")
{
    Console.Error.Write("Usage: dpapi-helper unprotect");
    return 1;
}

try
{
    var ciphertext = Convert.FromBase64String(Console.In.ReadToEnd());
    var plaintext = ProtectedData.Unprotect(ciphertext, null, DataProtectionScope.CurrentUser);
    try
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        Console.Write(Encoding.UTF8.GetString(plaintext));
        return 0;
    }
    finally
    {
        CryptographicOperations.ZeroMemory(plaintext);
    }
}
catch
{
    Console.Error.Write("Could not read the legacy credential for this Windows account.");
    return 1;
}
